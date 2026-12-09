'use strict';

const crypto = require('crypto');
const config = require('../config');
const models = require('../database/models');
const matchmaker = require('./matchmaker');
const timerManager = require('./timerManager');
const aiJudge = require('./aiJudge');
const settingsManager = require('./settingsManager');
const moderation = require('../utils/moderation');
const logger = require('../utils/logger');

const activeSessions = new Map();

const generateSessionId = () => crypto.randomBytes(12).toString('hex');

const getStanceLabel = (stance) =>
  stance === 'FOR' ? "👍 Ha / Qo'shilaman (FOR)" : "👎 Yo'q / Qarshiman (AGAINST)";

const getOpponentId = (session, userId) =>
  Number(userId) === Number(session.userForId) ? session.userAgainstId : session.userForId;

const getUserRole = (session, userId) =>
  Number(userId) === Number(session.userForId) ? 'FOR' : 'AGAINST';

const safeSendMessage = async (bot, chatId, text, extra) => {
  try {
    return await bot.telegram.sendMessage(chatId, text, extra);
  } catch (err) {
    logger.error(`Xabar yuborishda xatolik (${chatId}): ${err.message}`);
  }
};

const editOrSendWaitNotice = async (bot, entry, text) => {
  if (!entry.waitMessageId) return;
  try {
    await bot.telegram.editMessageText(entry.chatId, entry.waitMessageId, null, text);
  } catch {
    // Ignore if message was already modified/deleted
  }
};

const cleanupSessionState = (sessionId) => {
  const session = activeSessions.get(sessionId);
  if (!session) return;
  timerManager.clearTimers(sessionId);
  matchmaker.clearUserActiveSession(session.userForId);
  matchmaker.clearUserActiveSession(session.userAgainstId);
  activeSessions.delete(sessionId);
};

const buildDebateAgainKeyboard = () => ({
  reply_markup: {
    inline_keyboard: [
      [
        { text: '🔄 Yana bahslashish', callback_data: 'debate_again' },
        { text: '⚡ Tezkor bahs', callback_data: 'quick_match' }
      ]
    ]
  }
});

const getActiveSessionsList = () => {
  const now = Date.now();
  return [...activeSessions.values()].map((s) => ({
    sessionId: s.sessionId,
    topicTitle: s.topic.title,
    userForId: s.userForId,
    userAgainstId: s.userAgainstId,
    messageCount: s.messages.length,
    remainingSeconds: Math.max(0, Math.round((s.endTime - now) / 1000))
  }));
};

const forceCloseSession = async (bot, sessionId) => {
  const session = activeSessions.get(sessionId);
  if (!session || session.locked) return false;

  session.locked = true;
  timerManager.clearTimers(sessionId);

  const verdict = {
    winner: 'DRAW',
    for_score: 0,
    against_score: 0,
    for_feedback: "Sessiya admin tomonidan to'xtatildi.",
    against_feedback: "Sessiya admin tomonidan to'xtatildi.",
    verdict_summary: "Bahs admin tomonidan majburan yakunlandi (ELO o'zgarmadi)."
  };

  try {
    await models.completeDebateSession(sessionId, 'FORCE_CLOSED', verdict, session.messages);
    const { userForId: forId, userAgainstId: againstId } = session;
    cleanupSessionState(sessionId);

    const msg = "🛑 <b>Bahs admin tomonidan to'xtatildi.</b>\nELO ballaringiz o'zgarmadi.";
    await Promise.all([
      safeSendMessage(bot, forId, msg, { parse_mode: 'HTML' }),
      safeSendMessage(bot, againstId, msg, { parse_mode: 'HTML' })
    ]);
    return true;
  } catch (err) {
    logger.error(`Majburiy yopishda xatolik: ${err.message}`);
    cleanupSessionState(sessionId);
    return false;
  }
};

const startDebate = async (bot, userFor, userAgainst, topic) => {
  const s = settingsManager.getSettings();
  const durationMs = s.debateDurationSec * 1000;
  const durationMin = Math.round(s.debateDurationSec / 60);
  const sessionId = generateSessionId();
  const now = Date.now();

  const session = {
    sessionId,
    topic,
    userForId: Number(userFor.userId),
    userAgainstId: Number(userAgainst.userId),
    startTime: now,
    endTime: now + durationMs,
    messages: [],
    locked: false,
    lastMessageAt: {},
    toxicWarnings: {}
  };

  activeSessions.set(sessionId, session);
  matchmaker.setUserActiveSession(session.userForId, sessionId);
  matchmaker.setUserActiveSession(session.userAgainstId, sessionId);

  try {
    await models.createDebateSession(session);
    await Promise.all([
      editOrSendWaitNotice(bot, userFor, '✅ Raqib topildi! Bahs boshlanmoqda...'),
      editOrSendWaitNotice(bot, userAgainst, '✅ Raqib topildi! Bahs boshlanmoqda...')
    ]);

    const safeTopic = moderation.escapeHtml(topic.title);
    const commonRules =
      '📜 <b>Qoidalar:</b>\n' +
      `• Vaqt: <b>${durationMin} daqiqa (${s.debateDurationSec} soniya)</b>\n` +
      '• Faqat matnli argumentlar yuboring (maks. 500 belgi)\n' +
      '• Hurmatni saqlang, haqorat va spam taqiqlanadi\n' +
      "• Vaqt tugagach AI Hakam g'olibni aniqlaydi\n\n" +
      '✍️ <i>Birinchi argumentingizni yozing!</i>';

    const msgFor =
      '⚔️ <b>BAHS BOSHLANDI!</b>\n\n' +
      `📌 <b>Mavzu:</b> ${safeTopic}\n` +
      `🎯 <b>Sizning pozitsiyangiz:</b> ${getStanceLabel('FOR')}\n\n${commonRules}`;

    const msgAgainst =
      '⚔️ <b>BAHS BOSHLANDI!</b>\n\n' +
      `📌 <b>Mavzu:</b> ${safeTopic}\n` +
      `🎯 <b>Sizning pozitsiyangiz:</b> ${getStanceLabel('AGAINST')}\n\n${commonRules}`;

    const extra = {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🏳️ Taslim bo'lish", callback_data: `surrender_${sessionId}` },
            { text: '🚨 Shikoyat', callback_data: `report_${sessionId}` }
          ]
        ]
      }
    };

    timerManager.startTimers(
      sessionId,
      {
        onWarning60s: () => {
          const cur = activeSessions.get(sessionId);
          if (!cur || cur.locked) return;
          const warnText = '⏳ <b>Diqqat! Bahs tugashiga 1 daqiqa qoldi!</b>';
          safeSendMessage(bot, session.userForId, warnText, { parse_mode: 'HTML' });
          safeSendMessage(bot, session.userAgainstId, warnText, { parse_mode: 'HTML' });
        },
        onWarning15s: () => {
          const cur = activeSessions.get(sessionId);
          if (!cur || cur.locked) return;
          const warnText = '⚡ <b>Oxirgi 15 soniya! Yakuniy fikringizni yozib ulguring!</b>';
          safeSendMessage(bot, session.userForId, warnText, { parse_mode: 'HTML' });
          safeSendMessage(bot, session.userAgainstId, warnText, { parse_mode: 'HTML' });
        },
        onEnd: () =>
          finishDebate(bot, sessionId).catch((err) => {
            logger.error(`finishDebate kutilmagan xatolik: ${err.message}`);
            cleanupSessionState(sessionId);
          })
      },
      durationMs
    );

    await Promise.all([
      safeSendMessage(bot, session.userForId, msgFor, extra),
      safeSendMessage(bot, session.userAgainstId, msgAgainst, extra)
    ]);
  } catch (err) {
    logger.error(`Bahsni boshlashda xatolik: ${err.message}`);
    cleanupSessionState(sessionId);
    const failText = '⚠️ Bahsni boshlashda texnik xatolik yuz berdi. Iltimos, qaytadan urinib ko\'ring.';
    await Promise.all([
      safeSendMessage(bot, userFor.userId, failText),
      safeSendMessage(bot, userAgainst.userId, failText)
    ]);
  }
};

const handleToxicAutoBan = async (bot, session, offenderId) => {
  const s = settingsManager.getSettings();
  session.locked = true;
  timerManager.clearTimers(session.sessionId);

  const offenderRole = getUserRole(session, offenderId);
  const winnerRole = offenderRole === 'FOR' ? 'AGAINST' : 'FOR';
  const winnerId = winnerRole === 'FOR' ? session.userForId : session.userAgainstId;
  const loserId = Number(offenderId);

  logger.security(`AVTO-BAN (3x profanity): userId=${loserId}, sessionId=${session.sessionId}`);

  const verdict = {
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

  await Promise.all([
    models.updateUserStatsAfterDebate(winnerId, 'WIN', s.eloWin),
    models.updateUserStatsAfterDebate(loserId, 'LOSS', s.eloLoss),
    models.banUser(loserId, 'Bahsda ketma-ket 3 marta haqorat ishlatgani uchun (avto-ban)'),
    models.completeDebateSession(session.sessionId, 'AUTO_BANNED', verdict, session.messages)
  ]);

  cleanupSessionState(session.sessionId);

  const sends = [
    safeSendMessage(
      bot,
      winnerId,
      `🏆 <b>G'ALABA!</b> Raqibingiz haqorat qoidasini buzgani uchun diskvalifikatsiya qilindi (+${s.eloWin} ELO).`,
      { parse_mode: 'HTML', ...buildDebateAgainKeyboard() }
    ),
    safeSendMessage(
      bot,
      loserId,
      "🚫 <b>AVTO-BLOKLASH!</b> Ketma-ket 3 marta haqoratli so'z ishlatganingiz uchun bahsda mag'lub deb topildingiz va botdan bloklandingiz.",
      { parse_mode: 'HTML' }
    )
  ];

  for (const adminId of settingsManager.getAllAdminIds()) {
    sends.push(
      safeSendMessage(
        bot,
        adminId,
        `🔨 <b>AVTO-BAN:</b> Foydalanuvchi <code>${loserId}</code> bahsda 3 marta haqorat ishlatgani uchun bloklandi.`,
        { parse_mode: 'HTML' }
      )
    );
  }

  await Promise.all(sends);
  return true;
};

const handleRelayMessage = async (bot, ctx) => {
  const userId = ctx.from.id;
  const sessionId = matchmaker.getUserActiveSessionId(userId);
  if (!sessionId) return false;

  const session = activeSessions.get(sessionId);
  if (!session) {
    matchmaker.clearUserActiveSession(userId);
    return false;
  }

  if (session.locked) {
    await ctx.reply('⏳ Bahs vaqti tugagan. AI Hakam natijani hisoblamoqda...');
    return true;
  }

  if (typeof ctx.message?.text !== 'string') {
    await ctx.reply('⚠️ Faqat matnli argumentlar qabul qilinadi!');
    return true;
  }

  const text = ctx.message.text.trim();
  if (!text) return true;

  if (text.startsWith('/')) {
    await ctx.reply(
      "⚠️ Bahs davomida buyruqlar ishlamaydi. Agar chiqmoqchi bo'lsangiz, \"🏳️ Taslim bo'lish\" tugmasini bosing."
    );
    return true;
  }

  const now = Date.now();
  const uidKey = String(userId);
  if (now - (session.lastMessageAt[uidKey] || 0) < config.RATE_LIMIT_MS) {
    await ctx.reply('⏳ Juda tez yozmoqdasiz! Iltimos, xabarlar orasida kamida 2 soniya kuting.');
    return true;
  }

  if (text.length > config.MAX_MESSAGE_LENGTH) {
    await ctx.reply(
      `⚠️ Xabar juda uzun (${text.length} belgi). Maksimal uzunlik: ${config.MAX_MESSAGE_LENGTH} belgi.`
    );
    return true;
  }

  if (moderation.containsLink(text)) {
    await ctx.reply(
      '🚫 Faqat matnli argumentlar qabul qilinadi! Havolalar (link) va username yuborish taqiqlangan.'
    );
    return true;
  }

  if (moderation.containsProfanity(text)) {
    session.toxicWarnings[uidKey] = (session.toxicWarnings[uidKey] || 0) + 1;
    const count = session.toxicWarnings[uidKey];
    if (count >= 3) {
      return handleToxicAutoBan(bot, session, userId);
    }
    await ctx.reply(
      `🚫 Haqoratli so'zlar taqiqlanadi! Ogohlantirish: <b>${count}/3</b> (3-martada avtomatik bloklanasiz).`,
      { parse_mode: 'HTML' }
    );
    return true;
  }

  session.lastMessageAt[uidKey] = now;
  session.toxicWarnings[uidKey] = 0;
  const role = getUserRole(session, userId);
  const opponentId = getOpponentId(session, userId);

  session.messages.push({ role, text, timestamp: now });
  await safeSendMessage(bot, opponentId, `🗣 <b>Raqib:</b> ${moderation.escapeHtml(text)}`, {
    parse_mode: 'HTML'
  });
  return true;
};

const submitReportRecord = async (bot, sessionId, topicTitle, reporterId, reportedUserId, excerpt) => {
  const res = await models.createReport(sessionId, reporterId, reportedUserId, excerpt);
  if (!res.created) return { ok: false, reason: 'DUPLICATE' };

  const totalReports = await models.getUserReportCount(reportedUserId);
  let autoBanned = false;

  if (totalReports >= 3) {
    autoBanned = true;
    logger.security(`AVTO-BAN (3+ reports): userId=${reportedUserId}`);
    await models.banUser(reportedUserId, "3 ta shikoyat to'plangani uchun (avto-ban)");
    await models.resolveReport(res.id, 'AUTO_BANNED');
    await safeSendMessage(
      bot,
      reportedUserId,
      '🚫 Siz ustingizdan 3 ta shikoyat tushgani sababli avtomatik bloklandingiz.'
    );
  }

  const admins = settingsManager.getAllAdminIds();
  if (admins.length > 0) {
    const adminMsg =
      (autoBanned ? '🔨 <b>AVTO-BAN (3+ shikoyat)!</b>\n' : `🚨 <b>YANGI SHIKOYAT #${res.id}</b>\n\n`) +
      `📌 <b>Mavzu:</b> ${moderation.escapeHtml(topicTitle)}\n` +
      `👤 <b>Shikoyatchi ID:</b> <code>${reporterId}</code>\n` +
      `⚠️ <b>Shikoyat qilingan ID:</b> <code>${reportedUserId}</code> (Jami shikoyatlar: ${totalReports})\n\n` +
      `💬 <b>Oxirgi xabarlar:</b>\n<i>${moderation.escapeHtml(excerpt)}</i>`;

    const adminExtra = autoBanned
      ? { parse_mode: 'HTML' }
      : {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [
                { text: '🔨 Bloklash', callback_data: `admin_ban_report_${res.id}` },
                { text: '✅ Yopish', callback_data: `admin_dismiss_report_${res.id}` }
              ]
            ]
          }
        };

    await Promise.all(admins.map((id) => safeSendMessage(bot, id, adminMsg, adminExtra)));
  }

  return { ok: true, reportId: res.id, autoBanned };
};

const handleReport = async (bot, reporterId, targetSessionId) => {
  const sessionId = targetSessionId || matchmaker.getUserActiveSessionId(reporterId);
  const session = activeSessions.get(sessionId);
  const reporterNum = Number(reporterId);

  if (!session) {
    const dbSession = await models.getDebateSessionById(sessionId);
    if (!dbSession) return { ok: false, reason: 'NOT_FOUND' };
    if (reporterNum !== dbSession.user_for_id && reporterNum !== dbSession.user_against_id) {
      return { ok: false, reason: 'UNAUTHORIZED' };
    }
    const reportedId =
      reporterNum === dbSession.user_for_id ? dbSession.user_against_id : dbSession.user_for_id;
    return submitReportRecord(
      bot,
      sessionId,
      dbSession.topic_title,
      reporterNum,
      reportedId,
      'Yakunlangan bahs'
    );
  }

  if (reporterNum !== session.userForId && reporterNum !== session.userAgainstId) {
    return { ok: false, reason: 'UNAUTHORIZED' };
  }

  const opponentId = getOpponentId(session, reporterNum);
  const opponentRole = getUserRole(session, opponentId);

  const oppMessages = session.messages
    .filter((m) => m.role === opponentRole)
    .slice(-3)
    .map((m) => m.text);
  const excerpt = oppMessages.length > 0 ? oppMessages.join(' | ') : '(Raqib hali yozmagan)';

  return submitReportRecord(bot, sessionId, session.topic.title, reporterNum, opponentId, excerpt);
};

const handleSurrender = async (bot, userId, targetSessionId) => {
  const s = settingsManager.getSettings();
  const sessionId = targetSessionId || matchmaker.getUserActiveSessionId(userId);
  const session = activeSessions.get(sessionId);

  if (!session || session.locked) return false;
  if (Number(userId) !== session.userForId && Number(userId) !== session.userAgainstId) {
    return false;
  }

  session.locked = true;
  timerManager.clearTimers(sessionId);

  const surrendererRole = getUserRole(session, userId);
  const winnerRole = surrendererRole === 'FOR' ? 'AGAINST' : 'FOR';
  const winnerId = winnerRole === 'FOR' ? session.userForId : session.userAgainstId;
  const loserId = Number(userId);

  const verdict = {
    winner: winnerRole,
    for_score: winnerRole === 'FOR' ? 10 : 0,
    against_score: winnerRole === 'AGAINST' ? 10 : 0,
    for_feedback:
      winnerRole === 'FOR'
        ? "Raqib muddatidan oldin taslim bo'ldi."
        : 'Siz bahsni muddatidan oldin yakunladingiz.',
    against_feedback:
      winnerRole === 'AGAINST'
        ? "Raqib muddatidan oldin taslim bo'ldi."
        : 'Siz bahsni muddatidan oldin yakunladingiz.',
    verdict_summary:
      "Ishtirokchilardan biri bahsni muddatidan oldin tark etgani sababli g'alaba raqibga berildi."
  };

  try {
    await Promise.all([
      models.updateUserStatsAfterDebate(winnerId, 'WIN', s.eloWin),
      models.updateUserStatsAfterDebate(loserId, 'LOSS', s.eloLoss),
      models.completeDebateSession(sessionId, 'SURRENDERED', verdict, session.messages)
    ]);

    const extra = { parse_mode: 'HTML', ...buildDebateAgainKeyboard() };
    const winnerMsg =
      "🏆 <b>G'ALABA!</b>\n\n" +
      `📌 <b>Mavzu:</b> ${moderation.escapeHtml(session.topic.title)}\n` +
      "🏳️ Raqibingiz taslim bo'ldi.\n\n" +
      `📈 <b>ELO:</b> +${s.eloWin} ball`;
    const loserMsg =
      "🏳️ <b>BAHS YAKUNLANDI (Taslim bo'ldingiz)</b>\n\n" +
      `📌 <b>Mavzu:</b> ${moderation.escapeHtml(session.topic.title)}\n` +
      `📉 <b>ELO:</b> ${s.eloLoss} ball`;

    cleanupSessionState(sessionId);
    await Promise.all([
      safeSendMessage(bot, winnerId, winnerMsg, extra),
      safeSendMessage(bot, loserId, loserMsg, extra)
    ]);
    return true;
  } catch (err) {
    logger.error(`Taslim bo'lishni qayta ishlashda xatolik: ${err.message}`);
    cleanupSessionState(sessionId);
    return false;
  }
};

const formatScorecard = (session, verdict, role, questCompletedNow) => {
  const s = settingsManager.getSettings();
  const isWinner =
    (verdict.winner === 'FOR' && role === 'FOR') ||
    (verdict.winner === 'AGAINST' && role === 'AGAINST');
  const isDraw = verdict.winner === 'DRAW';

  let header;
  let eloText;
  if (isDraw) {
    header = '🤝 <b>NATIJA: DURANG!</b>';
    eloText = `+${s.eloDraw} ELO`;
  } else if (isWinner) {
    header = "🏆 <b>TABRIKLAYMIZ! SIZ G'OLIB BO'LDINGIZ!</b>";
    eloText = `+${s.eloWin} ELO`;
  } else {
    header = '😔 <b>BU SAFAR RAQIB USTUN KELDI</b>';
    eloText = `${s.eloLoss} ELO`;
  }

  const winnerLabel =
    verdict.winner === 'FOR'
      ? "👍 Qo'shilaman (FOR)"
      : verdict.winner === 'AGAINST'
      ? '👎 Qarshiman (AGAINST)'
      : '🤝 Durang';

  const yourRoleLabel = role === 'FOR' ? '👍 FOR' : '👎 AGAINST';
  const questBonusLine = questCompletedNow
    ? `\n🎯 <b>Kunlik vazifa bajarildi!</b> (+${config.DAILY_QUEST_BONUS_ELO} ELO bonus)`
    : '';

  return (
    `${header}\n\n` +
    `📌 <b>Mavzu:</b> ${moderation.escapeHtml(session.topic.title)}\n` +
    `🎯 <b>Sizning tomoningiz:</b> ${yourRoleLabel}\n` +
    `⚖️ <b>Hakam qarori:</b> ${winnerLabel}\n\n` +
    '📊 <b>Ballar:</b>\n' +
    `• 👍 FOR: <b>${verdict.for_score}/10</b>\n` +
    `• 👎 AGAINST: <b>${verdict.against_score}/10</b>\n\n` +
    `💬 <b>👍 FOR uchun izoh:</b>\n${moderation.escapeHtml(verdict.for_feedback)}\n\n` +
    `💬 <b>👎 AGAINST uchun izoh:</b>\n${moderation.escapeHtml(verdict.against_feedback)}\n\n` +
    `📝 <b>Yakuniy xulosa:</b>\n${moderation.escapeHtml(verdict.verdict_summary)}\n\n` +
    `📈 <b>Reyting o'zgarishi:</b> <code>${eloText}</code>${questBonusLine}`
  );
};

const publishHighlightIfEligible = async (bot, session, verdict) => {
  if (!config.HIGHLIGHT_CHANNEL_ID) return;
  const totalScore = (verdict.for_score || 0) + (verdict.against_score || 0);
  if (totalScore < config.HIGHLIGHT_MIN_TOTAL_SCORE) return;

  const winnerText =
    verdict.winner === 'FOR'
      ? "👍 Qo'shilaman (FOR)"
      : verdict.winner === 'AGAINST'
      ? '👎 Qarshiman (AGAINST)'
      : '🤝 Durang';

  const postText =
    '🔥 <b>KUN BAHSI (Anonim Arena)</b>\n\n' +
    `📌 <b>Mavzu:</b> ${moderation.escapeHtml(session.topic.title)}\n` +
    `📊 <b>Natija:</b> 👍 ${verdict.for_score}/10 — 👎 ${verdict.against_score}/10\n` +
    `🏆 <b>G'olib tomon:</b> ${winnerText}\n\n` +
    `⚖️ <b>AI Hakam xulosasi:</b>\n${moderation.escapeHtml(verdict.verdict_summary)}`;

  await safeSendMessage(bot, config.HIGHLIGHT_CHANNEL_ID, postText, { parse_mode: 'HTML' });
};

const finishDebate = async (bot, sessionId) => {
  const s = settingsManager.getSettings();
  const session = activeSessions.get(sessionId);
  if (!session || session.locked) return;

  session.locked = true;
  timerManager.clearTimers(sessionId);

  const forCount = session.messages.filter((m) => m.role === 'FOR').length;
  const againstCount = session.messages.length - forCount;

  if (forCount === 0 && againstCount === 0) {
    const emptyVerdict = {
      winner: 'DRAW',
      for_score: 0,
      against_score: 0,
      for_feedback: 'Bahs davomida birorta ham xabar yuborilmadi.',
      against_feedback: 'Bahs davomida birorta ham xabar yuborilmadi.',
      verdict_summary: "Har ikki ishtirokchi ham faollik ko'rsatmagani sababli bahs bekor qilindi."
    };

    try {
      // Faollik bo'lmagan bahs statistikaga (durang/kunlik vazifa) hisoblanmaydi.
      await models.completeDebateSession(sessionId, 'NO_ACTIVITY', emptyVerdict, session.messages);
      cleanupSessionState(sessionId);
      const msg =
        '⏰ <b>Vaqt tugadi!</b>\n\n' +
        "Har ikki tomon ham hech qanday argument yubormagani sababli bahs durang bilan yakunlandi (ELO o'zgarmadi).";
      const extra = { parse_mode: 'HTML', ...buildDebateAgainKeyboard() };
      await Promise.all([
        safeSendMessage(bot, session.userForId, msg, extra),
        safeSendMessage(bot, session.userAgainstId, msg, extra)
      ]);
    } catch (err) {
      logger.error(`Bo'sh bahsni yakunlashda xatolik: ${err.message}`);
      cleanupSessionState(sessionId);
    }
    return;
  }

  if (forCount === 0 || againstCount === 0) {
    const winnerRole = forCount > 0 ? 'FOR' : 'AGAINST';
    const winnerId = winnerRole === 'FOR' ? session.userForId : session.userAgainstId;
    const loserId = winnerRole === 'FOR' ? session.userAgainstId : session.userForId;

    const forfeitVerdict = {
      winner: winnerRole,
      for_score: winnerRole === 'FOR' ? 10 : 0,
      against_score: winnerRole === 'AGAINST' ? 10 : 0,
      for_feedback:
        winnerRole === 'FOR'
          ? "Raqib bahsda qatnashmagani uchun texnik g'alaba berildi."
          : "Bahs davomida birorta ham argument yubormadingiz (avtomatik mag'lubiyat).",
      against_feedback:
        winnerRole === 'AGAINST'
          ? "Raqib bahsda qatnashmagani uchun texnik g'alaba berildi."
          : "Bahs davomida birorta ham argument yubormadingiz (avtomatik mag'lubiyat).",
      verdict_summary:
        "Ishtirokchilardan biri bahs davomida umuman xabar yubormagani sababli texnik g'alaba faol ishtirokchiga berildi."
    };

    try {
      await Promise.all([
        models.updateUserStatsAfterDebate(winnerId, 'WIN', s.eloWin),
        models.updateUserStatsAfterDebate(loserId, 'LOSS', s.eloLoss),
        models.completeDebateSession(sessionId, 'AUTO_FORFEIT', forfeitVerdict, session.messages)
      ]);
      cleanupSessionState(sessionId);
      const extra = { parse_mode: 'HTML', ...buildDebateAgainKeyboard() };
      const winMsg =
        "🏆 <b>TEXNIK G'ALABA!</b>\n\n" +
        `📌 <b>Mavzu:</b> ${moderation.escapeHtml(session.topic.title)}\n` +
        'Raqibingiz birorta ham xabar yubormadi.\n\n' +
        `📈 <b>ELO:</b> +${s.eloWin} ball`;
      const loseMsg =
        "⏰ <b>AVTOMATIK MAG'LUBIYAT</b>\n\n" +
        `📌 <b>Mavzu:</b> ${moderation.escapeHtml(session.topic.title)}\n` +
        'Siz bahs davomida birorta ham argument yubormadingiz.\n\n' +
        `📉 <b>ELO:</b> ${s.eloLoss} ball`;
      await Promise.all([
        safeSendMessage(bot, winnerId, winMsg, extra),
        safeSendMessage(bot, loserId, loseMsg, extra)
      ]);
    } catch (err) {
      logger.error(`Auto-forfeit yakunlashda xatolik: ${err.message}`);
      cleanupSessionState(sessionId);
    }
    return;
  }

  const analyzingText = '⏰ Vaqt tugadi! AI Hakam bahsni tahlil qilmoqda... ⚖️';
  try {
    await Promise.all([
      safeSendMessage(bot, session.userForId, analyzingText),
      safeSendMessage(bot, session.userAgainstId, analyzingText)
    ]);

    const verdict = await aiJudge.evaluateDebate(session.topic.title, session.messages);
    const forOutcome = verdict.winner === 'FOR' ? 'WIN' : verdict.winner === 'AGAINST' ? 'LOSS' : 'DRAW';
    const againstOutcome =
      verdict.winner === 'AGAINST' ? 'WIN' : verdict.winner === 'FOR' ? 'LOSS' : 'DRAW';

    const forElo = forOutcome === 'WIN' ? s.eloWin : forOutcome === 'LOSS' ? s.eloLoss : s.eloDraw;
    const againstElo =
      againstOutcome === 'WIN' ? s.eloWin : againstOutcome === 'LOSS' ? s.eloLoss : s.eloDraw;

    const statResults = await Promise.all([
      models.updateUserStatsAfterDebate(session.userForId, forOutcome, forElo),
      models.updateUserStatsAfterDebate(session.userAgainstId, againstOutcome, againstElo),
      models.completeDebateSession(sessionId, 'COMPLETED', verdict, session.messages)
    ]);

    const forQuestBonus = Boolean(statResults[0]?.questCompletedNow);
    const againstQuestBonus = Boolean(statResults[1]?.questCompletedNow);

    const extra = { parse_mode: 'HTML', ...buildDebateAgainKeyboard() };
    const forCard = formatScorecard(session, verdict, 'FOR', forQuestBonus);
    const againstCard = formatScorecard(session, verdict, 'AGAINST', againstQuestBonus);

    cleanupSessionState(sessionId);

    await Promise.all([
      safeSendMessage(bot, session.userForId, forCard, extra),
      safeSendMessage(bot, session.userAgainstId, againstCard, extra),
      publishHighlightIfEligible(bot, session, verdict)
    ]);
  } catch (err) {
    logger.error(`AI Hakam bahsni yakunlashda xatolik: ${err.message}`);
    cleanupSessionState(sessionId);
  }
};

const cleanupOrphanedSessions = async (bot) => {
  const rows = await models.getOrphanedActiveSessions();
  if (!rows?.length) return 0;

  await models.markOrphanedSessionsClosed();
  const notice =
    "⚠️ Server qayta ishga tushirilganligi sababli faol bahs sessiyangiz xavfsiz yakunlandi (ELO ballaringiz o'zgarmadi).";

  await Promise.all(
    rows.flatMap((row) => [
      safeSendMessage(bot, row.user_for_id, notice),
      safeSendMessage(bot, row.user_against_id, notice)
    ])
  );
  return rows.length;
};

module.exports = {
  startDebate,
  handleRelayMessage,
  handleReport,
  handleSurrender,
  finishDebate,
  getActiveSessionsList,
  forceCloseSession,
  cleanupOrphanedSessions
};
