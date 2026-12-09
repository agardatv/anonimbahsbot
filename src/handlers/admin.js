'use strict';

var path = require('path');
var config = require('../config');
var models = require('../database/models');
var matchmaker = require('../services/matchmaker');
var debateManager = require('../services/debateManager');
var groupMatchManager = require('../services/groupMatchManager');
var aiJudge = require('../services/aiJudge');
var settingsManager = require('../services/settingsManager');
var moderation = require('../utils/moderation');
var ranks = require('../utils/ranks');
var logger = require('../utils/logger');

var awaitingBroadcast = {};
var awaitingNewTopic = {};
var awaitingTopicEdit = {}; // { [adminId]: topicId }

function isAdmin(userId) {
  return settingsManager.isAdmin(userId);
}

function isAwaitingBroadcast(userId) {
  return Boolean(awaitingBroadcast[String(userId)]);
}

function isAwaitingNewTopic(userId) {
  return Boolean(awaitingNewTopic[String(userId)]);
}

function isAwaitingTopicEdit(userId) {
  return Boolean(awaitingTopicEdit[String(userId)]);
}

function clearAdminInputStates(userId) {
  delete awaitingBroadcast[String(userId)];
  delete awaitingNewTopic[String(userId)];
  delete awaitingTopicEdit[String(userId)];
}

function sendAdminMenu(ctx, editExisting) {
  return models.getAdminDashboardStats().then(function (stats) {
    var qStats = matchmaker.getQueueStats();
    var aiStats = aiJudge.getAiMetrics();
    var s = settingsManager.getSettings();
    var grpCount = groupMatchManager.getActiveMatchesList().length;

    var text =
      '👑 <b>SUPER-ADMIN PANEL</b>\n\n' +
      '⚙️ <b>Texnik rejim:</b> ' + (s.maintenanceMode ? '🔴 YOQILGAN' : '🟢 O\'CHIRILGAN') + '\n' +
      '👥 Jami foydalanuvchilar: <b>' + stats.totalUsers + '</b> (Bloklangan: ' + stats.bannedUsers + ')\n' +
      '⚔️ Yakunlangan bahslar: <b>' + stats.totalDebates + '</b>\n' +
      '🟢 1v1 faol: <b>' + qStats.activeDebaters + '</b> | Navbatda: <b>' + qStats.totalWaiting + '</b> | Guruh faol: <b>' + grpCount + '</b>\n' +
      '📌 Faol mavzular: <b>' + stats.activeTopics + '</b>\n\n' +
      '📊 <b>Kunlik hisobot (24s):</b> +' + stats.newUsers24h + ' foydalanuvchi | ' + stats.debates24h + ' bahs\n' +
      '🤖 <b>AI Hakam:</b> ' + aiStats.totalCalls + ' so\'rov (' + aiStats.successCalls + ' OK / ' + aiStats.fallbackCalls + ' fallback)';

    var extra = {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '👥 Foydalanuvchilar', callback_data: 'admin_users_0' },
            { text: '🚫 Bloklanganlar', callback_data: 'admin_banned_list' }
          ],
          [
            { text: '💡 Takliflar (' + stats.pendingSuggestions + ')', callback_data: 'admin_suggestions' },
            { text: '🚨 Shikoyatlar (' + stats.openReports + ')', callback_data: 'admin_reports' }
          ],
          [
            { text: '📌 Mavzular', callback_data: 'admin_topics_0' },
            { text: '⚔️ Faol bahslar', callback_data: 'admin_active_debates' }
          ],
          [
            { text: '⚙️ Sozlamalar', callback_data: 'admin_settings' },
            { text: '📢 E\'lon (Broadcast)', callback_data: 'admin_broadcast' }
          ],
          [
            { text: '💾 Baza Backup', callback_data: 'admin_backup' },
            {
              text: s.maintenanceMode ? '🟢 Texnik rejim OFF' : '🔴 Texnik rejim ON',
              callback_data: 'admin_toggle_maintenance'
            }
          ],
          [{ text: '🔄 Yangilash', callback_data: 'admin_refresh' }]
        ]
      }
    };

    if (editExisting && ctx.callbackQuery) {
      return ctx.editMessageText(text, extra).catch(function () {});
    }
    return ctx.reply(text, extra);
  });
}

function showUsersList(ctx, page) {
  var perPage = 8;
  var reqPage = Math.max(0, page || 0);

  return Promise.all([
    models.getTotalUserCount(),
    models.getUsersPaginated(perPage, reqPage * perPage)
  ]).then(function (res) {
    var total = res[0] || 0;
    var users = res[1] || [];
    var totalPages = Math.max(1, Math.ceil(total / perPage));
    var currentPage = Math.max(0, Math.min(reqPage, totalPages - 1));

    if (users.length === 0) {
      return ctx
        .editMessageText('👥 Hozircha ro\'yxatdan o\'tgan foydalanuvchilar yo\'q.', {
          reply_markup: {
            inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
          }
        })
        .catch(function () {});
    }

    var lines = [
      '👥 <b>FOYDALANUVCHILAR (' + total + ' ta)</b> — Sahifa ' + (currentPage + 1) + '/' + totalPages + '\n' +
        '<i>Boshqarish (ELO qo\'shish/ayirish, bloklash) uchun foydalanuvchini tanlang:</i>\n'
    ];
    var rows = [];

    for (var i = 0; i < users.length; i++) {
      var u = users[i];
      var banIcon = u.is_banned ? '🚫 ' : '';
      var displayName = u.first_name || (u.username ? '@' + u.username : 'ID ' + u.user_id);
      lines.push(
        (currentPage * perPage + i + 1) + '. ' + banIcon +
          '<b>' + moderation.escapeHtml(displayName) + '</b> (<code>' + u.user_id + '</code>) — <b>' + u.elo_rating + ' ELO</b>'
      );
      rows.push([
        {
          text: banIcon + displayName + ' (' + u.elo_rating + ' ELO)',
          callback_data: 'admin_user_view_' + u.user_id + '_' + currentPage
        }
      ]);
    }

    if (totalPages > 1) {
      var nav = [];
      if (currentPage > 0) {
        nav.push({ text: '⬅️ Oldingi', callback_data: 'admin_users_' + (currentPage - 1) });
      }
      nav.push({ text: (currentPage + 1) + '/' + totalPages, callback_data: 'noop_users_page' });
      if (currentPage < totalPages - 1) {
        nav.push({ text: 'Keyingi ➡️', callback_data: 'admin_users_' + (currentPage + 1) });
      }
      rows.push(nav);
    }

    rows.push([{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]);

    return ctx
      .editMessageText(lines.join('\n'), {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: rows }
      })
      .catch(function () {});
  });
}

function showSettingsMenu(ctx) {
  var s = settingsManager.getSettings();
  var text =
    '⚙️ <b>TIZIM SOZLAMALARI (Jonli)</b>\n\n' +
    '⏱ Bahs vaqti: <b>' + s.debateDurationSec + ' soniya</b>\n' +
    '🏆 ELO (G\'alaba / Mag\'lubiyat / Durang): <b>+' + s.eloWin + ' / ' + s.eloLoss + ' / +' + s.eloDraw + '</b>\n' +
    '👥 Guruh jamoa limiti: <b>min ' + s.minTeamSize + ' — max ' + s.maxTeamSize + '</b>\n' +
    '💻 Localhost Dev Mode: <b>' + (config.DEV_MODE ? 'YOQILGAN' : 'O\'CHIRILGAN') + '</b>\n\n' +
    '<i>Tez o\'zgartirish uchun quyidagi tugmalardan foydalaning yoki buyruqlarni bering:</i>\n' +
    '• <code>/setduration &lt;soniya&gt;</code>\n' +
    '• <code>/setelorules &lt;win&gt; &lt;loss&gt; &lt;draw&gt;</code>\n' +
    '• <code>/setteam &lt;min&gt; &lt;max&gt;</code>\n' +
    '• <code>/addadmin &lt;id&gt;</code> | <code>/removeadmin &lt;id&gt;</code>';

  return ctx
    .editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '⏱ 60s', callback_data: 'admin_dur_60' },
            { text: '⏱ 180s (3m)', callback_data: 'admin_dur_180' },
            { text: '⏱ 300s (5m)', callback_data: 'admin_dur_300' }
          ],
          [{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]
        ]
      }
    })
    .catch(function () {});
}

function showTopicsManager(ctx, page) {
  return models.getAllTopics().then(function (topics) {
    var perPage = 6;
    var totalPages = Math.max(1, Math.ceil(topics.length / perPage));
    var currentPage = Math.max(0, Math.min(page || 0, totalPages - 1));
    var slice = topics.slice(currentPage * perPage, (currentPage + 1) * perPage);

    var rows = [[{ text: '➕ Yangi mavzu qo\'shish', callback_data: 'admin_add_topic' }]];

    for (var i = 0; i < slice.length; i++) {
      var t = slice[i];
      var statusIcon = t.is_active ? '✅' : '🚫';
      rows.push([
        {
          text: statusIcon + ' ' + t.title,
          callback_data: 'admin_topic_detail_' + t.id + '_' + currentPage
        }
      ]);
    }

    if (totalPages > 1) {
      var nav = [];
      if (currentPage > 0) {
        nav.push({ text: '⬅️', callback_data: 'admin_topics_' + (currentPage - 1) });
      }
      nav.push({ text: (currentPage + 1) + '/' + totalPages, callback_data: 'noop_page' });
      if (currentPage < totalPages - 1) {
        nav.push({ text: '➡️', callback_data: 'admin_topics_' + (currentPage + 1) });
      }
      rows.push(nav);
    }

    rows.push([{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]);

    return ctx
      .editMessageText(
        '📌 <b>MAVZULARNI BOSHQARISH</b>\n<i>(Tahrirlash, yoqish/o\'chirish yoki o\'chirish uchun tanlang)</i>',
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: rows }
        }
      )
      .catch(function () {});
  });
}

function showTopicDetail(ctx, topicId, page) {
  return models.getTopicById(topicId).then(function (topic) {
    if (!topic) {
      return showTopicsManager(ctx, page);
    }
    var statusText = topic.is_active ? '✅ Faol' : '🚫 O\'chirilgan';
    return ctx
      .editMessageText(
        '📌 <b>MAVZU #' + topic.id + '</b>\n\n' +
          '📝 ' + moderation.escapeHtml(topic.title) + '\n' +
          '📊 Holat: ' + statusText,
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: topic.is_active ? '🚫 O\'chirish' : '✅ Yoqish',
                  callback_data: 'admin_toggle_topic_' + topic.id + '_' + page
                },
                {
                  text: '✏️ Tahrirlash',
                  callback_data: 'admin_edit_topic_' + topic.id
                }
              ],
              [
                {
                  text: '🗑 Butunlay o\'chirish',
                  callback_data: 'admin_delete_topic_' + topic.id + '_' + page
                }
              ],
              [{ text: '⬅️ Mavzularga qaytish', callback_data: 'admin_topics_' + page }]
            ]
          }
        }
      )
      .catch(function () {});
  });
}

function showActiveDebates(ctx) {
  var list1v1 = debateManager.getActiveSessionsList();
  var listGroup = groupMatchManager.getActiveMatchesList();

  if (list1v1.length === 0 && listGroup.length === 0) {
    return ctx
      .editMessageText('⚔️ Hozirda faol 1v1 yoki guruh bahslari mavjud emas.', {
        reply_markup: {
          inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
        }
      })
      .catch(function () {});
  }

  var lines = ['⚔️ <b>FAOL BAHSLAR</b>\n'];
  var rows = [];

  for (var i = 0; i < list1v1.length && i < 5; i++) {
    var s = list1v1[i];
    lines.push(
      '<b>[1v1 #' + (i + 1) + ']</b> ' + moderation.escapeHtml(s.topicTitle) + '\n' +
        '• <code>' + s.userForId + '</code> vs <code>' + s.userAgainstId + '</code> (' + s.remainingSeconds + 's)\n'
    );
    rows.push([
      { text: '🛑 1v1 #' + (i + 1) + ' ni to\'xtatish', callback_data: 'admin_force_close_' + s.sessionId }
    ]);
  }

  for (var j = 0; j < listGroup.length && j < 5; j++) {
    var g = listGroup[j];
    lines.push(
      '<b>[GURUH #' + (j + 1) + ']</b> ' + moderation.escapeHtml(g.topicTitle) + '\n' +
        '• FOR: ' + g.forCount + ' | AGAINST: ' + g.againstCount + ' (' + g.remainingSeconds + 's)\n'
    );
    rows.push([
      { text: '🛑 Guruh #' + (j + 1) + ' ni to\'xtatish', callback_data: 'admin_force_close_grp_' + g.matchId }
    ]);
  }

  rows.push([
    { text: '🔄 Yangilash', callback_data: 'admin_active_debates' },
    { text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }
  ]);

  return ctx
    .editMessageText(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: rows }
    })
    .catch(function () {});
}

function showBannedList(ctx) {
  return models.getBannedUsers(10).then(function (rows) {
    if (!rows || rows.length === 0) {
      return ctx
        .editMessageText('✅ Bloklangan foydalanuvchilar yo\'q.', {
          reply_markup: {
            inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
          }
        })
        .catch(function () {});
    }

    var lines = ['🚫 <b>BLOKLANGAN FOYDALANUVCHILAR</b>\n'];
    var buttons = [];
    for (var i = 0; i < rows.length; i++) {
      var u = rows[i];
      lines.push(
        (i + 1) + '. <code>' + u.user_id + '</code> ' + moderation.escapeHtml(u.first_name || '') +
          ' — <i>' + moderation.escapeHtml(u.ban_reason || '-') + '</i>'
      );
      buttons.push([
        { text: '🔓 Bandan chiqarish (' + u.user_id + ')', callback_data: 'admin_unban_list_' + u.user_id }
      ]);
    }
    buttons.push([{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]);

    return ctx
      .editMessageText(lines.join('\n'), {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: buttons }
      })
      .catch(function () {});
  });
}

function showNextSuggestion(ctx) {
  return models.getPendingTopicSuggestions(1).then(function (rows) {
    if (!rows || rows.length === 0) {
      return ctx.editMessageText('✅ Kutilayotgan mavzu takliflari qolmadi.', {
        reply_markup: {
          inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
        }
      });
    }

    var sug = rows[0];
    return ctx.editMessageText(
      '💡 <b>MAVZU TAKLIFI #' + sug.id + '</b>\n\n' +
        '📌 <i>' + moderation.escapeHtml(sug.title) + '</i>\n' +
        '👤 Foydalanuvchi ID: <code>' + sug.user_id + '</code>',
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ Tasdiqlash', callback_data: 'admin_approve_sug_' + sug.id },
              { text: '❌ Rad etish', callback_data: 'admin_reject_sug_' + sug.id }
            ],
            [{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]
          ]
        }
      }
    );
  });
}

function showNextReport(ctx) {
  return models.getOpenReports(1).then(function (rows) {
    if (!rows || rows.length === 0) {
      return ctx.editMessageText('✅ Ochiq shikoyatlar mavjud emas.', {
        reply_markup: {
          inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
        }
      });
    }

    var rep = rows[0];
    return ctx.editMessageText(
      '🚨 <b>SHIKOYAT #' + rep.id + '</b>\n\n' +
        '👤 Shikoyatchi ID: <code>' + rep.reporter_id + '</code>\n' +
        '⚠️ Shikoyat qilingan ID: <code>' + rep.reported_user_id + '</code>\n' +
        '💬 Xabarlar:\n<i>' + moderation.escapeHtml(rep.excerpt || '-') + '</i>',
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '🔨 Bloklash', callback_data: 'admin_ban_report_' + rep.id },
              { text: '✅ Yopish', callback_data: 'admin_dismiss_report_' + rep.id }
            ],
            [{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]
          ]
        }
      }
    );
  });
}

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

function handleBroadcastInput(bot, ctx) {
  var userId = ctx.from.id;
  if (!isAwaitingBroadcast(userId) || !isAdmin(userId)) {
    clearAdminInputStates(userId);
    return Promise.resolve(false);
  }

  if (!ctx.message || typeof ctx.message.text !== 'string') {
    return ctx.reply('⚠️ Iltimos, e\'lonni matn shaklida yuboring (yoki /cancel bosing).').then(function () {
      return true;
    });
  }

  var text = ctx.message.text.trim();
  if (text === '/cancel') {
    clearAdminInputStates(userId);
    return ctx.reply('❌ E\'lon yuborish bekor qilindi.').then(function () {
      return true;
    });
  }

  clearAdminInputStates(userId);

  return models.getAllActiveUserIds().then(function (userIds) {
    var sent = 0;
    var failed = 0;
    var msgText = '📢 <b>ARENA E\'LONI</b>\n\n' + moderation.escapeHtml(text);

    return ctx
      .reply('⏳ ' + userIds.length + ' ta foydalanuvchiga e\'lon yuborilmoqda...')
      .then(function () {
        var chain = Promise.resolve();
        userIds.forEach(function (targetId) {
          chain = chain.then(function () {
            return bot.telegram
              .sendMessage(targetId, msgText, { parse_mode: 'HTML' })
              .then(function () {
                sent += 1;
              })
              .catch(function () {
                failed += 1;
              })
              .then(function () {
                return delay(40);
              });
          });
        });
        return chain;
      })
      .then(function () {
        return ctx.reply(
          '✅ <b>E\'lon yakunlandi!</b>\n\n• Yetkazildi: <b>' + sent + '</b>\n• Xatolik: <b>' + failed + '</b>',
          { parse_mode: 'HTML' }
        );
      })
      .then(function () {
        return true;
      });
  });
}

function handleNewTopicInput(ctx) {
  var userId = ctx.from.id;
  if (!isAwaitingNewTopic(userId) || !isAdmin(userId)) {
    clearAdminInputStates(userId);
    return Promise.resolve(false);
  }

  if (!ctx.message || typeof ctx.message.text !== 'string') {
    return ctx.reply('⚠️ Iltimos, mavzu matnini yuboring (yoki /cancel bosing).').then(function () {
      return true;
    });
  }

  var text = ctx.message.text.trim();
  if (text === '/cancel') {
    clearAdminInputStates(userId);
    return ctx.reply('❌ Mavzu qo\'shish bekor qilindi.').then(function () {
      return true;
    });
  }

  if (text.length < 5 || text.length > 200) {
    return ctx.reply('⚠️ Mavzu 5 dan 200 belgigacha bo\'lishi kerak.').then(function () {
      return true;
    });
  }

  clearAdminInputStates(userId);

  return models
    .addTopic(text, 'Admin')
    .then(function () {
      return ctx.reply('✅ Yangi mavzu bazaga qo\'shildi:\n📌 <i>' + moderation.escapeHtml(text) + '</i>', {
        parse_mode: 'HTML'
      });
    })
    .then(function () {
      return true;
    });
}

function handleTopicEditInput(ctx) {
  var userId = ctx.from.id;
  var topicId = awaitingTopicEdit[String(userId)];
  if (!topicId || !isAdmin(userId)) {
    clearAdminInputStates(userId);
    return Promise.resolve(false);
  }

  if (!ctx.message || typeof ctx.message.text !== 'string') {
    return ctx.reply('⚠️ Iltimos, yangi mavzu matnini yuboring (yoki /cancel bosing).').then(function () {
      return true;
    });
  }

  var text = ctx.message.text.trim();
  if (text === '/cancel') {
    clearAdminInputStates(userId);
    return ctx.reply('❌ Tahrirlash bekor qilindi.').then(function () {
      return true;
    });
  }

  clearAdminInputStates(userId);

  return models
    .updateTopicTitle(topicId, text)
    .then(function () {
      return ctx.reply('✅ Mavzu #' + topicId + ' yangilandi:\n📌 <i>' + moderation.escapeHtml(text) + '</i>', {
        parse_mode: 'HTML'
      });
    })
    .then(function () {
      return true;
    });
}

function sendUserInspection(ctx, targetId, editExisting, backPage) {
  return Promise.all([
    models.getUserStats(targetId),
    models.getUserReportCount(targetId)
  ]).then(function (res) {
    var user = res[0];
    var reportCount = res[1];
    if (!user) {
      return ctx.reply('⚠️ Foydalanuvchi topilmadi: <code>' + targetId + '</code>', {
        parse_mode: 'HTML'
      });
    }

    var banStatus = user.is_banned
      ? '🚫 Bloklangan (' + moderation.escapeHtml(user.ban_reason || '-') + ')'
      : '✅ Faol';

    var text =
      '👤 <b>FOYDALANUVCHI PROFILI</b>\n\n' +
      '🆔 ID: <code>' + user.user_id + '</code>\n' +
      '📛 Ism: ' + moderation.escapeHtml(user.first_name || '-') +
      (user.username ? ' (@' + moderation.escapeHtml(user.username) + ')' : '') + '\n' +
      '🎖 Unvon: ' + ranks.getRankByElo(user.elo_rating) + '\n' +
      '⚡ ELO: <code>' + user.elo_rating + '</code> (O\'rin #' + user.rank + ')\n' +
      '📊 Statistika: ' + user.wins + 'G / ' + user.losses + 'M / ' + user.draws + 'D\n' +
      '🚨 Shikoyatlar: ' + reportCount + '\n' +
      '🔒 Holat: ' + banStatus;

    var bp = backPage !== undefined && backPage !== null ? String(backPage) : 'x';
    var toggleBtn = user.is_banned
      ? { text: '🔓 Bandan chiqarish', callback_data: 'admin_toggle_ban_' + user.user_id + '_' + bp }
      : { text: '🔨 Bloklash', callback_data: 'admin_toggle_ban_' + user.user_id + '_' + bp };

    var keyboard = [
      [
        { text: '➕ +25 ELO', callback_data: 'admin_elo_' + user.user_id + '_25_' + bp },
        { text: '➖ -25 ELO', callback_data: 'admin_elo_' + user.user_id + '_-25_' + bp }
      ],
      [
        { text: '➕ +100 ELO', callback_data: 'admin_elo_' + user.user_id + '_100_' + bp },
        { text: '➖ -100 ELO', callback_data: 'admin_elo_' + user.user_id + '_-100_' + bp }
      ],
      [toggleBtn, { text: '🧹 Navbatdan chiqarish', callback_data: 'admin_kickq_' + user.user_id }]
    ];

    if (bp !== 'x') {
      keyboard.push([{ text: '⬅️ Foydalanuvchilar', callback_data: 'admin_users_' + bp }]);
    } else {
      keyboard.push([{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]);
    }

    var extra = {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: keyboard }
    };

    if (editExisting && ctx.callbackQuery) {
      return ctx.editMessageText(text, extra).catch(function () {});
    }
    return ctx.reply(text, extra);
  });
}

function sendDatabaseBackup(ctx) {
  var dbPath = path.resolve(config.DATABASE_URL);
  return ctx.replyWithDocument({ source: dbPath, filename: 'debate_backup.db' }).catch(function (err) {
    return ctx.reply('⚠️ Backup yuborishda xatolik: ' + err.message);
  });
}

function registerAdminHandlers(bot) {
  bot.command('admin', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    clearAdminInputStates(ctx.from.id);
    return sendAdminMenu(ctx, false);
  });

  bot.command('backup', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    return sendDatabaseBackup(ctx);
  });

  bot.command('banned', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    return models.getBannedUsers(20).then(function (rows) {
      if (!rows || rows.length === 0) return ctx.reply('✅ Bloklanganlar yo\'q.');
      var text = rows
        .map(function (r) {
          return '• <code>' + r.user_id + '</code> (' + moderation.escapeHtml(r.first_name || '') + ')';
        })
        .join('\n');
      return ctx.reply('🚫 <b>Bloklanganlar:</b>\n' + text, { parse_mode: 'HTML' });
    });
  });

  bot.command('user', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || isNaN(Number(parts[1]))) return ctx.reply('Foydalanish: /user <user_id>');
    return sendUserInspection(ctx, Number(parts[1]), false, 'x');
  });

  bot.command('ban', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || isNaN(Number(parts[1]))) return ctx.reply('Foydalanish: /ban <user_id> [sabab]');
    var targetId = Number(parts[1]);
    var reason = parts.slice(2).join(' ') || 'Admin tomonidan bloklandi';
    return models.banUser(targetId, reason).then(function () {
      logger.security('Admin ' + ctx.from.id + ' banned user ' + targetId + ' (' + reason + ')');
      bot.telegram.sendMessage(targetId, '🚫 Siz admin tomonidan bloklandingiz. Sabab: ' + reason).catch(function () {});
      return ctx.reply('🔨 Foydalanuvchi (<code>' + targetId + '</code>) bloklandi.', { parse_mode: 'HTML' });
    });
  });

  bot.command('unban', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || isNaN(Number(parts[1]))) return ctx.reply('Foydalanish: /unban <user_id>');
    var targetId = Number(parts[1]);
    return models.unbanUser(targetId).then(function () {
      logger.info('Admin ' + ctx.from.id + ' unbanned user ' + targetId);
      return ctx.reply('✅ Foydalanuvchi (<code>' + targetId + '</code>) bandan chiqarildi.', { parse_mode: 'HTML' });
    });
  });

  bot.command('setelo', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 3 || isNaN(Number(parts[1])) || isNaN(Number(parts[2]))) {
      return ctx.reply('Foydalanish: /setelo <user_id> <yangi_elo>');
    }
    var targetId = Number(parts[1]);
    var newElo = Number(parts[2]);
    return models.setUserElo(targetId, newElo).then(function () {
      logger.info('Admin ' + ctx.from.id + ' set ELO for ' + targetId + ' to ' + newElo);
      return ctx.reply('✅ <code>' + targetId + '</code> uchun ELO <b>' + Math.max(0, Math.round(newElo)) + '</b> ga o\'zgartirildi.', { parse_mode: 'HTML' });
    });
  });

  bot.command('setstats', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 6) {
      return ctx.reply('Foydalanish: /setstats <user_id> <wins> <losses> <draws> <elo>');
    }
    return models.setUserFullStats(parts[1], parts[2], parts[3], parts[4], parts[5]).then(function () {
      return ctx.reply('✅ Foydalanuvchi statistikasi yangilandi.');
    });
  });

  bot.command('setduration', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || isNaN(Number(parts[1]))) return ctx.reply('Foydalanish: /setduration <soniya>');
    return settingsManager.setDebateDurationSec(parts[1]).then(function (sec) {
      return ctx.reply('✅ Bahs vaqti ' + sec + ' soniyaga o\'zgartirildi.');
    });
  });

  bot.command('setelorules', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 4) return ctx.reply('Foydalanish: /setelorules <win> <loss> <draw>');
    return settingsManager.setEloRewards(parts[1], parts[2], parts[3]).then(function () {
      return ctx.reply('✅ ELO qoidalari yangilandi.');
    });
  });

  bot.command('setteam', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 3) return ctx.reply('Foydalanish: /setteam <min> <max>');
    return settingsManager.setTeamLimits(parts[1], parts[2]).then(function (s) {
      return ctx.reply('✅ Guruh jamoa limiti yangilandi: min ' + s.minTeamSize + ', max ' + s.maxTeamSize);
    });
  });

  bot.command('addadmin', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || isNaN(Number(parts[1]))) return ctx.reply('Foydalanish: /addadmin <user_id>');
    return settingsManager.addAdmin(parts[1]).then(function () {
      logger.security('Admin ' + ctx.from.id + ' added admin ' + parts[1]);
      return ctx.reply('✅ Yangi admin qo\'shildi: <code>' + parts[1] + '</code>', { parse_mode: 'HTML' });
    });
  });

  bot.command('removeadmin', function (ctx) {
    if (!isAdmin(ctx.from.id)) return;
    var parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || isNaN(Number(parts[1]))) return ctx.reply('Foydalanish: /removeadmin <user_id>');
    return settingsManager.removeAdmin(parts[1]).then(function () {
      logger.security('Admin ' + ctx.from.id + ' removed admin ' + parts[1]);
      return ctx.reply('✅ Admin olib tashlandi: <code>' + parts[1] + '</code>', { parse_mode: 'HTML' });
    });
  });

  bot.action('admin_refresh', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () { return sendAdminMenu(ctx, true); });
  });

  bot.action(/^admin_users_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () {
      return showUsersList(ctx, Number(ctx.match[1]));
    });
  });

  bot.action(/^admin_user_view_(\d+)_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () {
      return sendUserInspection(ctx, Number(ctx.match[1]), true, Number(ctx.match[2]));
    });
  });

  bot.action(/^admin_elo_(\d+)_(-?\d+)_(x|\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    var targetId = Number(ctx.match[1]);
    var delta = Number(ctx.match[2]);
    var backPage = ctx.match[3];

    return models.adjustUserElo(targetId, delta).then(function (newElo) {
      logger.info('Admin ' + ctx.from.id + ' adjusted ELO for ' + targetId + ' by ' + delta + ' -> ' + newElo);
      var sign = delta >= 0 ? '+' : '';
      return ctx
        .answerCbQuery('⚡ ELO: ' + sign + delta + ' (Yangi: ' + newElo + ')')
        .then(function () {
          return sendUserInspection(ctx, targetId, true, backPage);
        });
    });
  });

  bot.action(/^admin_toggle_ban_(\d+)_(x|\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    var targetId = Number(ctx.match[1]);
    var backPage = ctx.match[2];

    return models.isUserBanned(targetId).then(function (banInfo) {
      var op = banInfo.banned
        ? models.unbanUser(targetId)
        : models.banUser(targetId, 'Admin tomonidan bloklandi');
      return op.then(function () {
        logger.security('Admin ' + ctx.from.id + (banInfo.banned ? ' unbanned ' : ' banned ') + targetId);
        return ctx
          .answerCbQuery(banInfo.banned ? '🔓 Bandan chiqarildi!' : '🔨 Bloklandi!')
          .then(function () {
            return sendUserInspection(ctx, targetId, true, backPage);
          });
      });
    });
  });

  bot.action('admin_toggle_maintenance', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return settingsManager.toggleMaintenanceMode().then(function (on) {
      return ctx.answerCbQuery(on ? '🔴 Texnik rejim yoqildi' : '🟢 Texnik rejim o\'chirildi').then(function () {
        return sendAdminMenu(ctx, true);
      });
    });
  });

  bot.action('admin_settings', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () { return showSettingsMenu(ctx); });
  });

  bot.action(/^admin_dur_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return settingsManager.setDebateDurationSec(ctx.match[1]).then(function (sec) {
      return ctx.answerCbQuery('⏱ Vaqt: ' + sec + 's').then(function () {
        return showSettingsMenu(ctx);
      });
    });
  });

  bot.action('admin_backup', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery('💾 Yuborilmoqda...').then(function () {
      return sendDatabaseBackup(ctx);
    });
  });

  bot.action('admin_banned_list', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () { return showBannedList(ctx); });
  });

  bot.action(/^admin_unban_list_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return models.unbanUser(Number(ctx.match[1])).then(function () {
      return ctx.answerCbQuery('🔓 Bandan chiqarildi!').then(function () {
        return showBannedList(ctx);
      });
    });
  });

  bot.action(/^admin_topics_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () { return showTopicsManager(ctx, Number(ctx.match[1])); });
  });

  bot.action(/^admin_topic_detail_(\d+)_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () {
      return showTopicDetail(ctx, Number(ctx.match[1]), Number(ctx.match[2]));
    });
  });

  bot.action(/^admin_toggle_topic_(\d+)_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    var topicId = Number(ctx.match[1]);
    var page = Number(ctx.match[2]);
    return models.toggleTopicActive(topicId).then(function (newState) {
      return ctx.answerCbQuery(newState ? '✅ Mavzu yoqildi' : '🚫 Mavzu o\'chirildi').then(function () {
        return showTopicDetail(ctx, topicId, page);
      });
    });
  });

  bot.action(/^admin_edit_topic_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    clearAdminInputStates(ctx.from.id);
    awaitingTopicEdit[String(ctx.from.id)] = Number(ctx.match[1]);
    return ctx.answerCbQuery().then(function () {
      return ctx.reply('✏️ Yangi mavzu matnini yuboring (yoki /cancel):');
    });
  });

  bot.action(/^admin_delete_topic_(\d+)_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    var topicId = Number(ctx.match[1]);
    var page = Number(ctx.match[2]);
    return models.deleteTopic(topicId).then(function () {
      return ctx.answerCbQuery('🗑 Mavzu o\'chirildi').then(function () {
        return showTopicsManager(ctx, page);
      });
    });
  });

  bot.action('admin_add_topic', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    clearAdminInputStates(ctx.from.id);
    awaitingNewTopic[String(ctx.from.id)] = true;
    return ctx.answerCbQuery().then(function () {
      return ctx.reply('➕ Yangi bahs mavzusini yuboring (bekor qilish uchun /cancel):');
    });
  });

  bot.action('admin_active_debates', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () { return showActiveDebates(ctx); });
  });

  bot.action(/^admin_force_close_([a-f0-9]+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return debateManager.forceCloseSession(bot, ctx.match[1]).then(function (closed) {
      return ctx.answerCbQuery(closed ? '🛑 Bahs to\'xtatildi' : 'Allaqachon yakunlangan').then(function () {
        return showActiveDebates(ctx);
      });
    });
  });

  bot.action(/^admin_force_close_grp_([a-f0-9]+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return groupMatchManager.forceCloseGroupMatch(bot, ctx.match[1]).then(function (closed) {
      return ctx.answerCbQuery(closed ? '🛑 Guruh bahsi to\'xtatildi' : 'Allaqachon yakunlangan').then(function () {
        return showActiveDebates(ctx);
      });
    });
  });

  bot.action(/^admin_kickq_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    var removed = matchmaker.leaveQueue(Number(ctx.match[1]));
    return ctx.answerCbQuery(removed ? '🧹 Navbatdan chiqarildi' : 'Navbatda emas', { show_alert: true });
  });

  bot.action(/^admin_ban_user_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    var targetId = Number(ctx.match[1]);
    return models.banUser(targetId, 'Admin tomonidan bloklandi').then(function () {
      return ctx.answerCbQuery('🔨 Bloklandi!').then(function () {
        return ctx.editMessageReplyMarkup({
          inline_keyboard: [[{ text: '🔓 Bandan chiqarish', callback_data: 'admin_unban_user_' + targetId }]]
        }).catch(function () {});
      });
    });
  });

  bot.action(/^admin_unban_user_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    var targetId = Number(ctx.match[1]);
    return models.unbanUser(targetId).then(function () {
      return ctx.answerCbQuery('🔓 Bandan chiqarildi!').then(function () {
        return ctx.editMessageReplyMarkup({
          inline_keyboard: [[{ text: '🔨 Bloklash', callback_data: 'admin_ban_user_' + targetId }]]
        }).catch(function () {});
      });
    });
  });

  bot.action('admin_suggestions', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () { return showNextSuggestion(ctx); });
  });

  bot.action(/^admin_approve_sug_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return models.approveTopicSuggestion(Number(ctx.match[1])).then(function (sug) {
      if (sug && sug.user_id) {
        bot.telegram
          .sendMessage(sug.user_id, '🎉 Taklifingiz tasdiqlandi:\n📌 ' + sug.title)
          .catch(function () {});
      }
      return ctx.answerCbQuery('✅ Mavzu qo\'shildi!').then(function () { return showNextSuggestion(ctx); });
    });
  });

  bot.action(/^admin_reject_sug_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return models.rejectTopicSuggestion(Number(ctx.match[1])).then(function () {
      return ctx.answerCbQuery('❌ Rad etildi').then(function () { return showNextSuggestion(ctx); });
    });
  });

  bot.action('admin_reports', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return ctx.answerCbQuery().then(function () { return showNextReport(ctx); });
  });

  bot.action(/^admin_ban_report_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    var reportId = Number(ctx.match[1]);
    return models.getReportById(reportId).then(function (rep) {
      if (!rep) return ctx.answerCbQuery('Shikoyat topilmadi.', { show_alert: true });
      return models
        .banUser(rep.reported_user_id, 'Bahs qoidalarini buzganlik uchun')
        .then(function () { return models.resolveReport(reportId, 'BANNED'); })
        .then(function () {
          bot.telegram.sendMessage(rep.reported_user_id, '🚫 Hisobingiz admin tomonidan bloklandi.').catch(function () {});
          return ctx.answerCbQuery('🔨 Bloklandi!').then(function () { return showNextReport(ctx); });
        });
    });
  });

  bot.action(/^admin_dismiss_report_(\d+)$/, function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    return models.resolveReport(Number(ctx.match[1]), 'DISMISSED').then(function () {
      return ctx.answerCbQuery('✅ Yopildi').then(function () { return showNextReport(ctx); });
    });
  });

  bot.action('admin_broadcast', function (ctx) {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('Ruxsat yo\'q', { show_alert: true });
    clearAdminInputStates(ctx.from.id);
    awaitingBroadcast[String(ctx.from.id)] = true;
    return ctx.answerCbQuery().then(function () {
      return ctx.reply('📢 <b>Barcha foydalanuvchilarga yuboriladigan xabarni kiriting:</b>\n(Bekor qilish uchun /cancel)', { parse_mode: 'HTML' });
    });
  });
}

module.exports = {
  registerAdminHandlers: registerAdminHandlers,
  isAwaitingBroadcast: isAwaitingBroadcast,
  isAwaitingNewTopic: isAwaitingNewTopic,
  isAwaitingTopicEdit: isAwaitingTopicEdit,
  clearAdminInputStates: clearAdminInputStates,
  handleBroadcastInput: handleBroadcastInput,
  handleNewTopicInput: handleNewTopicInput,
  handleTopicEditInput: handleTopicEditInput
};
