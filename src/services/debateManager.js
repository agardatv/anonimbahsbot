'use strict';

var crypto = require('crypto');
var config = require('../config');
var models = require('../database/models');
var matchmaker = require('./matchmaker');
var timerManager = require('./timerManager');
var aiJudge = require('./aiJudge');
var settingsManager = require('./settingsManager');
var moderation = require('../utils/moderation');
var logger = require('../utils/logger');

// Maps sessionId -> DebateSession
var activeSessions = {};

function generateSessionId() {
  return crypto.randomBytes(12).toString('hex');
}

function getStanceLabel(stance) {
  return stance === 'FOR'
    ? '👍 Ha / Qo\'shilaman (FOR)'
    : '👎 Yo\'q / Qarshiman (AGAINST)';
}

function getOpponentId(session, userId) {
  if (Number(userId) === Number(session.userForId)) {
    return session.userAgainstId;
  }
  return session.userForId;
}

function getUserRole(session, userId) {
  return Number(userId) === Number(session.userForId) ? 'FOR' : 'AGAINST';
}

function safeSendMessage(bot, chatId, text, extra) {
  return bot.telegram.sendMessage(chatId, text, extra).catch(function (err) {
    logger.error('Xabar yuborishda xatolik (' + chatId + '):', err.message);
  });
}

function editOrSendWaitNotice(bot, entry, text) {
  if (entry.waitMessageId) {
    return bot.telegram
      .editMessageText(entry.chatId, entry.waitMessageId, null, text)
      .catch(function () {});
  }
  return Promise.resolve();
}

function cleanupSessionState(sessionId) {
  var session = activeSessions[sessionId];
  if (!session) {
    return;
  }
  timerManager.clearTimers(sessionId);
  matchmaker.clearUserActiveSession(session.userForId);
  matchmaker.clearUserActiveSession(session.userAgainstId);
  delete activeSessions[sessionId];
}

function buildDebateAgainKeyboard() {
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🔄 Yana bahslashish', callback_data: 'debate_again' },
          { text: '⚡ Tezkor bahs', callback_data: 'quick_match' }
        ]
      ]
    }
  };
}

function getActiveSessionsList() {
  var keys = Object.keys(activeSessions);
  var now = Date.now();
  var list = [];
  for (var i = 0; i < keys.length; i++) {
    var s = activeSessions[keys[i]];
    list.push({
      sessionId: s.sessionId,
      topicTitle: s.topic.title,
      userForId: s.userForId,
      userAgainstId: s.userAgainstId,
      messageCount: s.messages.length,
      remainingSeconds: Math.max(0, Math.round((s.endTime - now) / 1000))
    });
  }
  return list;
}

function forceCloseSession(bot, sessionId) {
  var session = activeSessions[sessionId];
  if (!session || session.locked) {
    return Promise.resolve(false);
  }
  session.locked = true;
  timerManager.clearTimers(sessionId);

  var verdict = {
    winner: 'DRAW',
    for_score: 0,
    against_score: 0,
    for_feedback: 'Sessiya admin tomonidan to\'xtatildi.',
    against_feedback: 'Sessiya admin tomonidan to\'xtatildi.',
    verdict_summary: 'Bahs admin tomonidan majburan yakunlandi (ELO o\'zgarmadi).'
  };

  return models
    .completeDebateSession(sessionId, 'FORCE_CLOSED', verdict, session.messages)
    .then(function () {
      var forId = session.userForId;
      var againstId = session.userAgainstId;
      cleanupSessionState(sessionId);
      var msg =
        '🛑 <b>Bahs admin tomonidan to\'xtatildi.</b>\n' +
        'ELO ballaringiz o\'zgarmadi.';
      return Promise.all([
        safeSendMessage(bot, forId, msg, { parse_mode: 'HTML' }),
        safeSendMessage(bot, againstId, msg, { parse_mode: 'HTML' })
      ]);
    })
    .then(function () {
      return true;
    })
    .catch(function (err) {
      logger.error('Majburiy yopishda xatolik:', err.message);
      cleanupSessionState(sessionId);
      return false;
    });
}

function startDebate(bot, userFor, userAgainst, topic) {
  var s = settingsManager.getSettings();
  var durationMs = s.debateDurationSec * 1000;
  var durationMin = Math.round(s.debateDurationSec / 60);
  var sessionId = generateSessionId();
  var now = Date.now();
  var endTime = now + durationMs;

  var session = {
    sessionId: sessionId,
    topic: topic,
    userForId: Number(userFor.userId),
    userAgainstId: Number(userAgainst.userId),
    startTime: now,
    endTime: endTime,
    messages: [],
    locked: false,
    lastMessageAt: {},
    toxicWarnings: {}
  };

  activeSessions[sessionId] = session;
  matchmaker.setUserActiveSession(session.userForId, sessionId);
  matchmaker.setUserActiveSession(session.userAgainstId, sessionId);

  return models
    .createDebateSession(session)
    .then(function () {
      return Promise.all([
        editOrSendWaitNotice(bot, userFor, '✅ Raqib topildi! Bahs boshlanmoqda...'),
        editOrSendWaitNotice(bot, userAgainst, '✅ Raqib topildi! Bahs boshlanmoqda...')
      ]);
    })
    .then(function () {
      var safeTopic = moderation.escapeHtml(topic.title);
      var commonRules =
        '📜 <b>Qoidalar:</b>\n' +
        '• Vaqt: <b>' + durationMin + ' daqiqa (' + s.debateDurationSec + ' soniya)</b>\n' +
        '• Faqat matnli argumentlar yuboring (maks. 500 belgi)\n' +
        '• Hurmatni saqlang, haqorat va spam taqiqlanadi\n' +
        '• Vaqt tugagach AI Hakam g\'olibni aniqlaydi\n\n' +
        '✍️ <i>Birinchi argumentingizni yozing!</i>';

      var msgFor =
        '⚔️ <b>BAHS BOSHLANDI!</b>\n\n' +
        '📌 <b>Mavzu:</b> ' + safeTopic + '\n' +
        '🎯 <b>Sizning pozitsiyangiz:</b> ' + getStanceLabel('FOR') + '\n\n' +
        commonRules;

      var msgAgainst =
        '⚔️ <b>BAHS BOSHLANDI!</b>\n\n' +
        '📌 <b>Mavzu:</b> ' + safeTopic + '\n' +
        '🎯 <b>Sizning pozitsiyangiz:</b> ' + getStanceLabel('AGAINST') + '\n\n' +
        commonRules;

      var extra = {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '🏳️ Taslim bo\'lish', callback_data: 'surrender_' + sessionId },
              { text: '🚨 Shikoyat', callback_data: 'report_' + sessionId }
            ]
          ]
        }
      };

      timerManager.startTimers(
        sessionId,
        {
          onWarning60s: function () {
            if (!activeSessions[sessionId] || activeSessions[sessionId].locked) {
              return;
            }
            var warnText = '⏳ <b>Diqqat! Bahs tugashiga 1 daqiqa qoldi!</b>';
            safeSendMessage(bot, session.userForId, warnText, { parse_mode: 'HTML' });
            safeSendMessage(bot, session.userAgainstId, warnText, { parse_mode: 'HTML' });
          },
          onWarning15s: function () {
            if (!activeSessions[sessionId] || activeSessions[sessionId].locked) {
              return;
            }
            var warnText = '⚡ <b>Oxirgi 15 soniya! Yakuniy fikringizni yozib ulguring!</b>';
            safeSendMessage(bot, session.userForId, warnText, { parse_mode: 'HTML' });
            safeSendMessage(bot, session.userAgainstId, warnText, { parse_mode: 'HTML' });
          },
          onEnd: function () {
            finishDebate(bot, sessionId);
          }
        },
        durationMs
      );

      return Promise.all([
        safeSendMessage(bot, session.userForId, msgFor, extra),
        safeSendMessage(bot, session.userAgainstId, msgAgainst, extra)
      ]);
    })
    .catch(function (err) {
      logger.error('Bahsni boshlashda xatolik:', err.message);
      cleanupSessionState(sessionId);
    });
}

function handleToxicAutoBan(bot, session, offenderId) {
  var s = settingsManager.getSettings();
  session.locked = true;
  timerManager.clearTimers(session.sessionId);

  var offenderRole = getUserRole(session, offenderId);
  var winnerRole = offenderRole === 'FOR' ? 'AGAINST' : 'FOR';
  var winnerId = winnerRole === 'FOR' ? session.userForId : session.userAgainstId;
  var loserId = Number(offenderId);

  logger.security('AVTO-BAN (3x profanity): userId=' + loserId + ', sessionId=' + session.sessionId);

  var verdict = {
    winner: winnerRole,
    for_score: winnerRole === 'FOR' ? 10 : 0,
    against_score: winnerRole === 'AGAINST' ? 10 : 0,
    for_feedback:
      winnerRole === 'FOR'
        ? 'Raqib ketma-ket 3 marta haqorat ishlatgani uchun diskvalifikatsiya qilindi.'
        : 'Ketma-ket 3 marta haqorat ishlatganingiz uchun avtomatik bloklandingiz.',
    against_feedback:
      winnerRole === 'AGAINST'
        ? 'Raqib ketma-ket 3 marta haqorat ishlatgani uchun diskvalifikatsiya qilindi.'
        : 'Ketma-ket 3 marta haqorat ishlatganingiz uchun avtomatik bloklandingiz.',
    verdict_summary: 'Haqorat qoidasini 3 marta buzgan ishtirokchi avtomatik diskvalifikatsiya qilindi.'
  };

  return Promise.all([
    models.updateUserStatsAfterDebate(winnerId, 'WIN', s.eloWin),
    models.updateUserStatsAfterDebate(loserId, 'LOSS', s.eloLoss),
    models.banUser(loserId, 'Bahsda ketma-ket 3 marta haqorat ishlatgani uchun (avto-ban)'),
    models.completeDebateSession(session.sessionId, 'AUTO_BANNED', verdict, session.messages)
  ])
    .then(function () {
      cleanupSessionState(session.sessionId);
      var sends = [
        safeSendMessage(
          bot,
          winnerId,
          '🏆 <b>G\'ALABA!</b> Raqibingiz haqorat qoidasini buzgani uchun diskvalifikatsiya qilindi (+' +
            s.eloWin +
            ' ELO).',
          Object.assign({ parse_mode: 'HTML' }, buildDebateAgainKeyboard())
        ),
        safeSendMessage(
          bot,
          loserId,
          '🚫 <b>AVTO-BLOKLASH!</b> Ketma-ket 3 marta haqoratli so\'z ishlatganingiz uchun bahsda mag\'lub deb topildingiz va botdan bloklandingiz.',
          { parse_mode: 'HTML' }
        )
      ];

      var admins = settingsManager.getAllAdminIds();
      for (var i = 0; i < admins.length; i++) {
        sends.push(
          safeSendMessage(
            bot,
            admins[i],
            '🔨 <b>AVTO-BAN:</b> Foydalanuvchi <code>' +
              loserId +
              '</code> bahsda 3 marta haqorat ishlatgani uchun bloklandi.',
            { parse_mode: 'HTML' }
          )
        );
      }
      return Promise.all(sends);
    })
    .then(function () {
      return true;
    });
}

function handleRelayMessage(bot, ctx) {
  var userId = ctx.from.id;
  var sessionId = matchmaker.getUserActiveSessionId(userId);
  if (!sessionId) {
    return Promise.resolve(false);
  }

  var session = activeSessions[sessionId];
  if (!session) {
    matchmaker.clearUserActiveSession(userId);
    return Promise.resolve(false);
  }

  if (session.locked) {
    return ctx
      .reply('⏳ Bahs vaqti tugagan. AI Hakam natijani hisoblamoqda...')
      .then(function () {
        return true;
      });
  }

  if (!ctx.message || typeof ctx.message.text !== 'string') {
    return ctx
      .reply('⚠️ Faqat matnli argumentlar qabul qilinadi!')
      .then(function () {
        return true;
      });
  }

  var text = ctx.message.text.trim();
  if (!text) {
    return Promise.resolve(true);
  }

  if (text.charAt(0) === '/') {
    return ctx
      .reply('⚠️ Bahs davomida buyruqlar ishlamaydi. Agar chiqmoqchi bo\'lsangiz, "🏳️ Taslim bo\'lish" tugmasini bosing.')
      .then(function () {
        return true;
      });
  }

  var now = Date.now();
  var uidKey = String(userId);
  var lastTime = session.lastMessageAt[uidKey] || 0;
  if (now - lastTime < config.RATE_LIMIT_MS) {
    return ctx
      .reply('⏳ Juda tez yozmoqdasiz! Iltimos, xabarlar orasida kamida 2 soniya kuting.')
      .then(function () {
        return true;
      });
  }

  if (text.length > config.MAX_MESSAGE_LENGTH) {
    return ctx
      .reply(
        '⚠️ Xabar juda uzun (' +
          text.length +
          ' belgi). Maksimal uzunlik: ' +
          config.MAX_MESSAGE_LENGTH +
          ' belgi.'
      )
      .then(function () {
        return true;
      });
  }

  if (moderation.containsLink(text)) {
    return ctx
      .reply('🚫 Faqat matnli argumentlar qabul qilinadi! Havolalar (link) va username yuborish taqiqlangan.')
      .then(function () {
        return true;
      });
  }

  if (moderation.containsProfanity(text)) {
    session.toxicWarnings[uidKey] = (session.toxicWarnings[uidKey] || 0) + 1;
    var count = session.toxicWarnings[uidKey];
    if (count >= 3) {
      return handleToxicAutoBan(bot, session, userId);
    }
    return ctx
      .reply(
        '🚫 Haqoratli so\'zlar taqiqlanadi! Ogohlantirish: <b>' +
          count +
          '/3</b> (3-martada avtomatik bloklanasiz).',
        { parse_mode: 'HTML' }
      )
      .then(function () {
        return true;
      });
  }

  session.lastMessageAt[uidKey] = now;

  var role = getUserRole(session, userId);
  var opponentId = getOpponentId(session, userId);

  session.messages.push({
    role: role,
    text: text,
    timestamp: now
  });

  var relayText = '🗣 <b>Raqib:</b> ' + moderation.escapeHtml(text);

  return safeSendMessage(bot, opponentId, relayText, { parse_mode: 'HTML' }).then(function () {
    return true;
  });
}

function handleReport(bot, reporterId, targetSessionId) {
  var sessionId = targetSessionId || matchmaker.getUserActiveSessionId(reporterId);
  var session = activeSessions[sessionId];
  var reporterNum = Number(reporterId);

  if (!session) {
    return models.getDebateSessionById(sessionId).then(function (dbSession) {
      if (!dbSession) {
        return { ok: false, reason: 'NOT_FOUND' };
      }
      if (reporterNum !== dbSession.user_for_id && reporterNum !== dbSession.user_against_id) {
        return { ok: false, reason: 'UNAUTHORIZED' };
      }
      var reportedId =
        reporterNum === dbSession.user_for_id ? dbSession.user_against_id : dbSession.user_for_id;
      return submitReportRecord(bot, sessionId, dbSession.topic_title, reporterNum, reportedId, 'Yakunlangan bahs');
    });
  }

  if (reporterNum !== session.userForId && reporterNum !== session.userAgainstId) {
    return Promise.resolve({ ok: false, reason: 'UNAUTHORIZED' });
  }

  var opponentId = getOpponentId(session, reporterNum);
  var opponentRole = getUserRole(session, opponentId);

  var oppMessages = [];
  for (var i = session.messages.length - 1; i >= 0 && oppMessages.length < 3; i--) {
    if (session.messages[i].role === opponentRole) {
      oppMessages.unshift(session.messages[i].text);
    }
  }
  var excerpt = oppMessages.length > 0 ? oppMessages.join(' | ') : '(Raqib hali yozmagan)';

  return submitReportRecord(bot, sessionId, session.topic.title, reporterNum, opponentId, excerpt);
}

function submitReportRecord(bot, sessionId, topicTitle, reporterId, reportedUserId, excerpt) {
  return models.createReport(sessionId, reporterId, reportedUserId, excerpt).then(function (res) {
    if (!res.created) {
      return { ok: false, reason: 'DUPLICATE' };
    }

    return models.getUserReportCount(reportedUserId).then(function (totalReports) {
      var autoBanned = false;
      var chain = Promise.resolve();

      if (totalReports >= 3) {
        autoBanned = true;
        logger.security('AVTO-BAN (3+ reports): userId=' + reportedUserId);
        chain = models
          .banUser(reportedUserId, '3 ta shikoyat to\'plangani uchun (avto-ban)')
          .then(function () {
            return models.resolveReport(res.id, 'AUTO_BANNED');
          })
          .then(function () {
            return safeSendMessage(
              bot,
              reportedUserId,
              '🚫 Siz ustingizdan 3 ta shikoyat tushgani sababli avtomatik bloklandingiz.'
            );
          });
      }

      return chain.then(function () {
        var admins = settingsManager.getAllAdminIds();
        var notifyAdmins = [];
        if (admins.length > 0) {
          var adminMsg =
            (autoBanned ? '🔨 <b>AVTO-BAN (3+ shikoyat)!</b>\n' : '🚨 <b>YANGI SHIKOYAT #' + res.id + '</b>\n\n') +
            '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(topicTitle) + '\n' +
            '👤 <b>Shikoyatchi ID:</b> <code>' + reporterId + '</code>\n' +
            '⚠️ <b>Shikoyat qilingan ID:</b> <code>' + reportedUserId + '</code> (Jami shikoyatlar: ' + totalReports + ')\n\n' +
            '💬 <b>Oxirgi xabarlar:</b>\n<i>' + moderation.escapeHtml(excerpt) + '</i>';

          var adminExtra = autoBanned
            ? { parse_mode: 'HTML' }
            : {
                parse_mode: 'HTML',
                reply_markup: {
                  inline_keyboard: [
                    [
                      { text: '🔨 Bloklash', callback_data: 'admin_ban_report_' + res.id },
                      { text: '✅ Yopish', callback_data: 'admin_dismiss_report_' + res.id }
                    ]
                  ]
                }
              };

          for (var i = 0; i < admins.length; i++) {
            notifyAdmins.push(safeSendMessage(bot, admins[i], adminMsg, adminExtra));
          }
        }

        return Promise.all(notifyAdmins).then(function () {
          return { ok: true, reportId: res.id, autoBanned: autoBanned };
        });
      });
    });
  });
}

function handleSurrender(bot, userId, targetSessionId) {
  var s = settingsManager.getSettings();
  var sessionId = targetSessionId || matchmaker.getUserActiveSessionId(userId);
  var session = activeSessions[sessionId];

  if (!session || session.locked) {
    return Promise.resolve(false);
  }

  if (Number(userId) !== session.userForId && Number(userId) !== session.userAgainstId) {
    return Promise.resolve(false);
  }

  session.locked = true;
  timerManager.clearTimers(sessionId);

  var surrendererRole = getUserRole(session, userId);
  var winnerRole = surrendererRole === 'FOR' ? 'AGAINST' : 'FOR';
  var winnerId = winnerRole === 'FOR' ? session.userForId : session.userAgainstId;
  var loserId = Number(userId);

  var verdict = {
    winner: winnerRole,
    for_score: winnerRole === 'FOR' ? 10 : 0,
    against_score: winnerRole === 'AGAINST' ? 10 : 0,
    for_feedback:
      winnerRole === 'FOR'
        ? 'Raqib muddatidan oldin taslim bo\'ldi.'
        : 'Siz bahsni muddatidan oldin yakunladingiz.',
    against_feedback:
      winnerRole === 'AGAINST'
        ? 'Raqib muddatidan oldin taslim bo\'ldi.'
        : 'Siz bahsni muddatidan oldin yakunladingiz.',
    verdict_summary: 'Ishtirokchilardan biri bahsni muddatidan oldin tark etgani sababli g\'alaba raqibga berildi.'
  };

  return Promise.all([
    models.updateUserStatsAfterDebate(winnerId, 'WIN', s.eloWin),
    models.updateUserStatsAfterDebate(loserId, 'LOSS', s.eloLoss),
    models.completeDebateSession(sessionId, 'SURRENDERED', verdict, session.messages)
  ])
    .then(function () {
      var extra = Object.assign({ parse_mode: 'HTML' }, buildDebateAgainKeyboard());
      var winnerMsg =
        '🏆 <b>G\'ALABA!</b>\n\n' +
        '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(session.topic.title) + '\n' +
        '🏳️ Raqibingiz taslim bo\'ldi.\n\n' +
        '📈 <b>ELO:</b> +' + s.eloWin + ' ball';

      var loserMsg =
        '🏳️ <b>BAHS YAKUNLANDI (Taslim bo\'ldingiz)</b>\n\n' +
        '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(session.topic.title) + '\n' +
        '📉 <b>ELO:</b> ' + s.eloLoss + ' ball';

      cleanupSessionState(sessionId);

      return Promise.all([
        safeSendMessage(bot, winnerId, winnerMsg, extra),
        safeSendMessage(bot, loserId, loserMsg, extra)
      ]);
    })
    .then(function () {
      return true;
    })
    .catch(function (err) {
      logger.error('Taslim bo\'lishni qayta ishlashda xatolik:', err.message);
      cleanupSessionState(sessionId);
      return false;
    });
}

function formatScorecard(session, verdict, role, questCompletedNow) {
  var s = settingsManager.getSettings();
  var isWinner =
    (verdict.winner === 'FOR' && role === 'FOR') ||
    (verdict.winner === 'AGAINST' && role === 'AGAINST');
  var isDraw = verdict.winner === 'DRAW';

  var header;
  var eloText;
  if (isDraw) {
    header = '🤝 <b>NATIJA: DURANG!</b>';
    eloText = '+' + s.eloDraw + ' ELO';
  } else if (isWinner) {
    header = '🏆 <b>TABRIKLAYMIZ! SIZ G\'OLIB BO\'LDINGIZ!</b>';
    eloText = '+' + s.eloWin + ' ELO';
  } else {
    header = '😔 <b>BU SAFAR RAQIB USTUN KELDI</b>';
    eloText = s.eloLoss + ' ELO';
  }

  var winnerLabel =
    verdict.winner === 'FOR'
      ? '👍 Qo\'shilaman (FOR)'
      : verdict.winner === 'AGAINST'
      ? '👎 Qarshiman (AGAINST)'
      : '🤝 Durang';

  var yourRoleLabel = role === 'FOR' ? '👍 FOR' : '👎 AGAINST';
  var questBonusLine = questCompletedNow
    ? '\n🎯 <b>Kunlik vazifa bajarildi!</b> (+' + config.DAILY_QUEST_BONUS_ELO + ' ELO bonus)'
    : '';

  return (
    header + '\n\n' +
    '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(session.topic.title) + '\n' +
    '🎯 <b>Sizning tomoningiz:</b> ' + yourRoleLabel + '\n' +
    '⚖️ <b>Hakam qarori:</b> ' + winnerLabel + '\n\n' +
    '📊 <b>Ballar:</b>\n' +
    '• 👍 FOR: <b>' + verdict.for_score + '/10</b>\n' +
    '• 👎 AGAINST: <b>' + verdict.against_score + '/10</b>\n\n' +
    '💬 <b>👍 FOR uchun izoh:</b>\n' + moderation.escapeHtml(verdict.for_feedback) + '\n\n' +
    '💬 <b>👎 AGAINST uchun izoh:</b>\n' + moderation.escapeHtml(verdict.against_feedback) + '\n\n' +
    '📝 <b>Yakuniy xulosa:</b>\n' + moderation.escapeHtml(verdict.verdict_summary) + '\n\n' +
    '📈 <b>Reyting o\'zgarishi:</b> <code>' + eloText + '</code>' +
    questBonusLine
  );
}

function publishHighlightIfEligible(bot, session, verdict) {
  if (!config.HIGHLIGHT_CHANNEL_ID) {
    return Promise.resolve();
  }
  var totalScore = (verdict.for_score || 0) + (verdict.against_score || 0);
  if (totalScore < config.HIGHLIGHT_MIN_TOTAL_SCORE) {
    return Promise.resolve();
  }

  var winnerText =
    verdict.winner === 'FOR'
      ? '👍 Qo\'shilaman (FOR)'
      : verdict.winner === 'AGAINST'
      ? '👎 Qarshiman (AGAINST)'
      : '🤝 Durang';

  var postText =
    '🔥 <b>KUN BAHSI (Anonim Arena)</b>\n\n' +
    '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(session.topic.title) + '\n' +
    '📊 <b>Natija:</b> 👍 ' + verdict.for_score + '/10 — 👎 ' + verdict.against_score + '/10\n' +
    '🏆 <b>G\'olib tomon:</b> ' + winnerText + '\n\n' +
    '⚖️ <b>AI Hakam xulosasi:</b>\n' + moderation.escapeHtml(verdict.verdict_summary);

  return safeSendMessage(bot, config.HIGHLIGHT_CHANNEL_ID, postText, { parse_mode: 'HTML' });
}

function finishDebate(bot, sessionId) {
  var s = settingsManager.getSettings();
  var session = activeSessions[sessionId];
  if (!session || session.locked) {
    return Promise.resolve();
  }

  session.locked = true;
  timerManager.clearTimers(sessionId);

  var forCount = 0;
  var againstCount = 0;
  for (var i = 0; i < session.messages.length; i++) {
    if (session.messages[i].role === 'FOR') {
      forCount += 1;
    } else {
      againstCount += 1;
    }
  }

  if (forCount === 0 && againstCount === 0) {
    var emptyVerdict = {
      winner: 'DRAW',
      for_score: 0,
      against_score: 0,
      for_feedback: 'Bahs davomida birorta ham xabar yuborilmadi.',
      against_feedback: 'Bahs davomida birorta ham xabar yuborilmadi.',
      verdict_summary: 'Har ikki ishtirokchi ham faollik ko\'rsatmagani sababli bahs bekor qilindi.'
    };

    return Promise.all([
      models.updateUserStatsAfterDebate(session.userForId, 'DRAW', 0),
      models.updateUserStatsAfterDebate(session.userAgainstId, 'DRAW', 0),
      models.completeDebateSession(sessionId, 'NO_ACTIVITY', emptyVerdict, session.messages)
    ])
      .then(function () {
        cleanupSessionState(sessionId);
        var msg =
          '⏰ <b>Vaqt tugadi!</b>\n\n' +
          'Har ikki tomon ham hech qanday argument yubormagani sababli bahs durang bilan yakunlandi (ELO o\'zgarmadi).';
        var extra = Object.assign({ parse_mode: 'HTML' }, buildDebateAgainKeyboard());
        return Promise.all([
          safeSendMessage(bot, session.userForId, msg, extra),
          safeSendMessage(bot, session.userAgainstId, msg, extra)
        ]);
      })
      .catch(function (err) {
        logger.error('Bo\'sh bahsni yakunlashda xatolik:', err.message);
        cleanupSessionState(sessionId);
      });
  }

  if (forCount === 0 || againstCount === 0) {
    var winnerRole = forCount > 0 ? 'FOR' : 'AGAINST';
    var winnerId = winnerRole === 'FOR' ? session.userForId : session.userAgainstId;
    var loserId = winnerRole === 'FOR' ? session.userAgainstId : session.userForId;

    var forfeitVerdict = {
      winner: winnerRole,
      for_score: winnerRole === 'FOR' ? 10 : 0,
      against_score: winnerRole === 'AGAINST' ? 10 : 0,
      for_feedback:
        winnerRole === 'FOR'
          ? 'Raqib bahsda qatnashmagani uchun texnik g\'alaba berildi.'
          : 'Bahs davomida birorta ham argument yubormadingiz (avtomatik mag\'lubiyat).',
      against_feedback:
        winnerRole === 'AGAINST'
          ? 'Raqib bahsda qatnashmagani uchun texnik g\'alaba berildi.'
          : 'Bahs davomida birorta ham argument yubormadingiz (avtomatik mag\'lubiyat).',
      verdict_summary:
        'Ishtirokchilardan biri bahs davomida umuman xabar yubormagani sababli texnik g\'alaba faol ishtirokchiga berildi.'
    };

    return Promise.all([
      models.updateUserStatsAfterDebate(winnerId, 'WIN', s.eloWin),
      models.updateUserStatsAfterDebate(loserId, 'LOSS', s.eloLoss),
      models.completeDebateSession(sessionId, 'AUTO_FORFEIT', forfeitVerdict, session.messages)
    ])
      .then(function () {
        cleanupSessionState(sessionId);
        var extra = Object.assign({ parse_mode: 'HTML' }, buildDebateAgainKeyboard());
        var winMsg =
          '🏆 <b>TEXNIK G\'ALABA!</b>\n\n' +
          '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(session.topic.title) + '\n' +
          'Raqibingiz birorta ham xabar yubormadi.\n\n' +
          '📈 <b>ELO:</b> +' + s.eloWin + ' ball';
        var loseMsg =
          '⏰ <b>AVTOMATIK MAG\'LUBIYAT</b>\n\n' +
          '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(session.topic.title) + '\n' +
          'Siz bahs davomida birorta ham argument yubormadingiz.\n\n' +
          '📉 <b>ELO:</b> ' + s.eloLoss + ' ball';
        return Promise.all([
          safeSendMessage(bot, winnerId, winMsg, extra),
          safeSendMessage(bot, loserId, loseMsg, extra)
        ]);
      })
      .catch(function (err) {
        logger.error('Auto-forfeit yakunlashda xatolik:', err.message);
        cleanupSessionState(sessionId);
      });
  }

  var analyzingText = '⏰ Vaqt tugadi! AI Hakam bahsni tahlil qilmoqda... ⚖️';

  return Promise.all([
    safeSendMessage(bot, session.userForId, analyzingText),
    safeSendMessage(bot, session.userAgainstId, analyzingText)
  ])
    .then(function () {
      return aiJudge.evaluateDebate(session.topic.title, session.messages);
    })
    .then(function (verdict) {
      var forOutcome =
        verdict.winner === 'FOR' ? 'WIN' : verdict.winner === 'AGAINST' ? 'LOSS' : 'DRAW';
      var againstOutcome =
        verdict.winner === 'AGAINST' ? 'WIN' : verdict.winner === 'FOR' ? 'LOSS' : 'DRAW';

      var forElo =
        forOutcome === 'WIN' ? s.eloWin : forOutcome === 'LOSS' ? s.eloLoss : s.eloDraw;
      var againstElo =
        againstOutcome === 'WIN' ? s.eloWin : againstOutcome === 'LOSS' ? s.eloLoss : s.eloDraw;

      return Promise.all([
        models.updateUserStatsAfterDebate(session.userForId, forOutcome, forElo),
        models.updateUserStatsAfterDebate(session.userAgainstId, againstOutcome, againstElo),
        models.completeDebateSession(sessionId, 'COMPLETED', verdict, session.messages)
      ]).then(function (statResults) {
        var forQuestBonus = Boolean(statResults[0] && statResults[0].questCompletedNow);
        var againstQuestBonus = Boolean(statResults[1] && statResults[1].questCompletedNow);

        var extra = Object.assign({ parse_mode: 'HTML' }, buildDebateAgainKeyboard());
        var forCard = formatScorecard(session, verdict, 'FOR', forQuestBonus);
        var againstCard = formatScorecard(session, verdict, 'AGAINST', againstQuestBonus);

        cleanupSessionState(sessionId);

        return Promise.all([
          safeSendMessage(bot, session.userForId, forCard, extra),
          safeSendMessage(bot, session.userAgainstId, againstCard, extra),
          publishHighlightIfEligible(bot, session, verdict)
        ]);
      });
    })
    .catch(function (err) {
      logger.error('AI Hakam bahsni yakunlashda xatolik:', err.message);
      cleanupSessionState(sessionId);
    });
}

function cleanupOrphanedSessions(bot) {
  return models.getOrphanedActiveSessions().then(function (rows) {
    if (!rows || rows.length === 0) {
      return 0;
    }

    return models.markOrphanedSessionsClosed().then(function () {
      var notice =
        '⚠️ Server qayta ishga tushirilganligi sababli faol bahs sessiyangiz xavfsiz yakunlandi (ELO ballaringiz o\'zgarmadi).';
      var sends = [];
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        sends.push(safeSendMessage(bot, row.user_for_id, notice));
        sends.push(safeSendMessage(bot, row.user_against_id, notice));
      }
      return Promise.all(sends).then(function () {
        return rows.length;
      });
    });
  });
}

module.exports = {
  startDebate: startDebate,
  handleRelayMessage: handleRelayMessage,
  handleReport: handleReport,
  handleSurrender: handleSurrender,
  finishDebate: finishDebate,
  getActiveSessionsList: getActiveSessionsList,
  forceCloseSession: forceCloseSession,
  cleanupOrphanedSessions: cleanupOrphanedSessions
};
