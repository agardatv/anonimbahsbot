'use strict';

const { setTimeout: delay } = require('timers/promises');
const config = require('../config');
const db = require('../database/db');
const models = require('../database/models');
const matchmaker = require('../services/matchmaker');
const debateManager = require('../services/debateManager');
const groupMatchManager = require('../services/groupMatchManager');
const aiJudge = require('../services/aiJudge');
const settingsManager = require('../services/settingsManager');
const moderation = require('../utils/moderation');
const ranks = require('../utils/ranks');
const logger = require('../utils/logger');

const awaitingBroadcast = new Set();
const awaitingNewTopic = new Set();
const awaitingTopicEdit = new Map();

const isAdmin = (userId) => settingsManager.isAdmin(userId);
const isAwaitingBroadcast = (userId) => awaitingBroadcast.has(String(userId));
const isAwaitingNewTopic = (userId) => awaitingNewTopic.has(String(userId));
const isAwaitingTopicEdit = (userId) => awaitingTopicEdit.has(String(userId));

const clearAdminInputStates = (userId) => {
  const key = String(userId);
  awaitingBroadcast.delete(key);
  awaitingNewTopic.delete(key);
  awaitingTopicEdit.delete(key);
};

const sendAdminMenu = async (ctx, editExisting) => {
  const stats = await models.getAdminDashboardStats();
  const qStats = matchmaker.getQueueStats();
  const aiStats = aiJudge.getAiMetrics();
  const s = settingsManager.getSettings();
  const grpCount = groupMatchManager.getActiveMatchesList().length;

  const text =
    '👑 <b>SUPER-ADMIN PANEL</b>\n\n' +
    `⚙️ <b>Texnik rejim:</b> ${s.maintenanceMode ? '🔴 YOQILGAN' : "🟢 O'CHIRILGAN"}\n` +
    `👥 Jami foydalanuvchilar: <b>${stats.totalUsers}</b> (Bloklangan: ${stats.bannedUsers})\n` +
    `⚔️ Yakunlangan bahslar: <b>${stats.totalDebates}</b>\n` +
    `🟢 1v1 faol: <b>${qStats.activeDebaters}</b> | Navbatda: <b>${qStats.totalWaiting}</b> | Guruh faol: <b>${grpCount}</b>\n` +
    `📌 Faol mavzular: <b>${stats.activeTopics}</b>\n\n` +
    `📊 <b>Kunlik hisobot (24s):</b> +${stats.newUsers24h} foydalanuvchi | ${stats.debates24h} bahs\n` +
    `🤖 <b>AI Hakam:</b> ${aiStats.totalCalls} so'rov (${aiStats.successCalls} OK / ${aiStats.fallbackCalls} fallback)`;

  const extra = {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '👥 Foydalanuvchilar', callback_data: 'admin_users_0' },
          { text: '🚫 Bloklanganlar', callback_data: 'admin_banned_list' }
        ],
        [
          { text: `💡 Takliflar (${stats.pendingSuggestions})`, callback_data: 'admin_suggestions' },
          { text: `🚨 Shikoyatlar (${stats.openReports})`, callback_data: 'admin_reports' }
        ],
        [
          { text: '📌 Mavzular', callback_data: 'admin_topics_0' },
          { text: '⚔️ Faol bahslar', callback_data: 'admin_active_debates' }
        ],
        [
          { text: '⚙️ Sozlamalar', callback_data: 'admin_settings' },
          { text: "📢 E'lon (Broadcast)", callback_data: 'admin_broadcast' }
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
    return ctx.editMessageText(text, extra).catch(() => {});
  }
  return ctx.reply(text, extra);
};

const showUsersList = async (ctx, page) => {
  const perPage = 8;
  const reqPage = Math.max(0, page || 0);
  const [total, users] = await Promise.all([
    models.getTotalUserCount(),
    models.getUsersPaginated(perPage, reqPage * perPage)
  ]);

  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const currentPage = Math.max(0, Math.min(reqPage, totalPages - 1));

  if (users.length === 0) {
    return ctx
      .editMessageText("👥 Hozircha ro'yxatdan o'tgan foydalanuvchilar yo'q.", {
        reply_markup: {
          inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
        }
      })
      .catch(() => {});
  }

  const lines = [
    `👥 <b>FOYDALANUVCHILAR (${total} ta)</b> — Sahifa ${currentPage + 1}/${totalPages}\n` +
      "<i>Boshqarish (ELO qo'shish/ayirish, bloklash) uchun foydalanuvchini tanlang:</i>\n"
  ];
  const rows = [];

  users.forEach((u, i) => {
    const banIcon = u.is_banned ? '🚫 ' : '';
    const displayName = u.first_name || (u.username ? `@${u.username}` : `ID ${u.user_id}`);
    lines.push(
      `${currentPage * perPage + i + 1}. ${banIcon}<b>${moderation.escapeHtml(displayName)}</b> (<code>${u.user_id}</code>) — <b>${u.elo_rating} ELO</b>`
    );
    rows.push([
      {
        text: `${banIcon}${displayName} (${u.elo_rating} ELO)`,
        callback_data: `admin_user_view_${u.user_id}_${currentPage}`
      }
    ]);
  });

  if (totalPages > 1) {
    const nav = [];
    if (currentPage > 0) {
      nav.push({ text: '⬅️ Oldingi', callback_data: `admin_users_${currentPage - 1}` });
    }
    nav.push({ text: `${currentPage + 1}/${totalPages}`, callback_data: 'noop_users_page' });
    if (currentPage < totalPages - 1) {
      nav.push({ text: 'Keyingi ➡️', callback_data: `admin_users_${currentPage + 1}` });
    }
    rows.push(nav);
  }

  rows.push([{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]);

  return ctx
    .editMessageText(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: rows }
    })
    .catch(() => {});
};

const showSettingsMenu = (ctx) => {
  const s = settingsManager.getSettings();
  const text =
    '⚙️ <b>TIZIM SOZLAMALARI (Jonli)</b>\n\n' +
    `⏱ Bahs vaqti: <b>${s.debateDurationSec} soniya</b>\n` +
    `🏆 ELO (G'alaba / Mag'lubiyat / Durang): <b>+${s.eloWin} / ${s.eloLoss} / +${s.eloDraw}</b>\n` +
    `👥 Guruh jamoa limiti: <b>min ${s.minTeamSize} — max ${s.maxTeamSize}</b>\n` +
    `💻 Localhost Dev Mode: <b>${config.DEV_MODE ? 'YOQILGAN' : "O'CHIRILGAN"}</b>\n\n` +
    "<i>Tez o'zgartirish uchun quyidagi tugmalardan foydalaning yoki buyruqlarni bering:</i>\n" +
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
    .catch(() => {});
};

const showTopicsManager = async (ctx, page) => {
  const topics = await models.getAllTopics();
  const perPage = 6;
  const totalPages = Math.max(1, Math.ceil(topics.length / perPage));
  const currentPage = Math.max(0, Math.min(page || 0, totalPages - 1));
  const slice = topics.slice(currentPage * perPage, (currentPage + 1) * perPage);

  const rows = [[{ text: "➕ Yangi mavzu qo'shish", callback_data: 'admin_add_topic' }]];
  for (const t of slice) {
    rows.push([
      {
        text: `${t.is_active ? '✅' : '🚫'} ${t.title}`,
        callback_data: `admin_topic_detail_${t.id}_${currentPage}`
      }
    ]);
  }

  if (totalPages > 1) {
    const nav = [];
    if (currentPage > 0) nav.push({ text: '⬅️', callback_data: `admin_topics_${currentPage - 1}` });
    nav.push({ text: `${currentPage + 1}/${totalPages}`, callback_data: 'noop_page' });
    if (currentPage < totalPages - 1) {
      nav.push({ text: '➡️', callback_data: `admin_topics_${currentPage + 1}` });
    }
    rows.push(nav);
  }

  rows.push([{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]);

  return ctx
    .editMessageText(
      "📌 <b>MAVZULARNI BOSHQARISH</b>\n<i>(Tahrirlash, yoqish/o'chirish yoki o'chirish uchun tanlang)</i>",
      { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } }
    )
    .catch(() => {});
};

const showTopicDetail = async (ctx, topicId, page) => {
  const topic = await models.getTopicById(topicId);
  if (!topic) return showTopicsManager(ctx, page);

  const statusText = topic.is_active ? '✅ Faol' : "🚫 O'chirilgan";
  return ctx
    .editMessageText(
      `📌 <b>MAVZU #${topic.id}</b>\n\n📝 ${moderation.escapeHtml(topic.title)}\n📊 Holat: ${statusText}`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: topic.is_active ? "🚫 O'chirish" : '✅ Yoqish',
                callback_data: `admin_toggle_topic_${topic.id}_${page}`
              },
              { text: '✏️ Tahrirlash', callback_data: `admin_edit_topic_${topic.id}` }
            ],
            [
              {
                text: "🗑 Butunlay o'chirish",
                callback_data: `admin_delete_topic_${topic.id}_${page}`
              }
            ],
            [{ text: '⬅️ Mavzularga qaytish', callback_data: `admin_topics_${page}` }]
          ]
        }
      }
    )
    .catch(() => {});
};

const showActiveDebates = (ctx) => {
  const list1v1 = debateManager.getActiveSessionsList();
  const listGroup = groupMatchManager.getActiveMatchesList();

  if (list1v1.length === 0 && listGroup.length === 0) {
    return ctx
      .editMessageText('⚔️ Hozirda faol 1v1 yoki guruh bahslari mavjud emas.', {
        reply_markup: {
          inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
        }
      })
      .catch(() => {});
  }

  const lines = ['⚔️ <b>FAOL BAHSLAR</b>\n'];
  const rows = [];

  list1v1.slice(0, 5).forEach((s, i) => {
    lines.push(
      `<b>[1v1 #${i + 1}]</b> ${moderation.escapeHtml(s.topicTitle)}\n• <code>${s.userForId}</code> vs <code>${s.userAgainstId}</code> (${s.remainingSeconds}s)\n`
    );
    rows.push([
      { text: `🛑 1v1 #${i + 1} ni to'xtatish`, callback_data: `admin_force_close_${s.sessionId}` }
    ]);
  });

  listGroup.slice(0, 5).forEach((g, j) => {
    lines.push(
      `<b>[GURUH #${j + 1}]</b> ${moderation.escapeHtml(g.topicTitle)}\n• FOR: ${g.forCount} | AGAINST: ${g.againstCount} (${g.remainingSeconds}s)\n`
    );
    rows.push([
      {
        text: `🛑 Guruh #${j + 1} ni to'xtatish`,
        callback_data: `admin_force_close_grp_${g.matchId}`
      }
    ]);
  });

  rows.push([
    { text: '🔄 Yangilash', callback_data: 'admin_active_debates' },
    { text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }
  ]);

  return ctx
    .editMessageText(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: rows }
    })
    .catch(() => {});
};

const showBannedList = async (ctx) => {
  const rows = await models.getBannedUsers(10);
  if (!rows?.length) {
    return ctx
      .editMessageText("✅ Bloklangan foydalanuvchilar yo'q.", {
        reply_markup: {
          inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
        }
      })
      .catch(() => {});
  }

  const lines = ['🚫 <b>BLOKLANGAN FOYDALANUVCHILAR</b>\n'];
  const buttons = [];
  rows.forEach((u, i) => {
    lines.push(
      `${i + 1}. <code>${u.user_id}</code> ${moderation.escapeHtml(u.first_name || '')} — <i>${moderation.escapeHtml(u.ban_reason || '-')}</i>`
    );
    buttons.push([
      { text: `🔓 Bandan chiqarish (${u.user_id})`, callback_data: `admin_unban_list_${u.user_id}` }
    ]);
  });
  buttons.push([{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]);

  return ctx
    .editMessageText(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: buttons }
    })
    .catch(() => {});
};

const showNextSuggestion = async (ctx) => {
  const rows = await models.getPendingTopicSuggestions(1);
  if (!rows?.length) {
    return ctx.editMessageText('✅ Kutilayotgan mavzu takliflari qolmadi.', {
      reply_markup: {
        inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
      }
    });
  }

  const sug = rows[0];
  return ctx.editMessageText(
    `💡 <b>MAVZU TAKLIFI #${sug.id}</b>\n\n📌 <i>${moderation.escapeHtml(sug.title)}</i>\n👤 Foydalanuvchi ID: <code>${sug.user_id}</code>`,
    {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ Tasdiqlash', callback_data: `admin_approve_sug_${sug.id}` },
            { text: '❌ Rad etish', callback_data: `admin_reject_sug_${sug.id}` }
          ],
          [{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]
        ]
      }
    }
  );
};

const showNextReport = async (ctx) => {
  const rows = await models.getOpenReports(1);
  if (!rows?.length) {
    return ctx.editMessageText('✅ Ochiq shikoyatlar mavjud emas.', {
      reply_markup: {
        inline_keyboard: [[{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]]
      }
    });
  }

  const rep = rows[0];
  return ctx.editMessageText(
    `🚨 <b>SHIKOYAT #${rep.id}</b>\n\n` +
      `👤 Shikoyatchi ID: <code>${rep.reporter_id}</code>\n` +
      `⚠️ Shikoyat qilingan ID: <code>${rep.reported_user_id}</code>\n` +
      `💬 Xabarlar:\n<i>${moderation.escapeHtml(rep.excerpt || '-')}</i>`,
    {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🔨 Bloklash', callback_data: `admin_ban_report_${rep.id}` },
            { text: '✅ Yopish', callback_data: `admin_dismiss_report_${rep.id}` }
          ],
          [{ text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }]
        ]
      }
    }
  );
};

const handleBroadcastInput = async (bot, ctx) => {
  const userId = ctx.from.id;
  if (!isAwaitingBroadcast(userId) || !isAdmin(userId)) {
    clearAdminInputStates(userId);
    return false;
  }

  if (typeof ctx.message?.text !== 'string') {
    await ctx.reply("⚠️ Iltimos, e'lonni matn shaklida yuboring (yoki /cancel bosing).");
    return true;
  }

  const text = ctx.message.text.trim();
  if (text === '/cancel') {
    clearAdminInputStates(userId);
    await ctx.reply("❌ E'lon yuborish bekor qilindi.");
    return true;
  }

  clearAdminInputStates(userId);
  const userIds = await models.getAllActiveUserIds();
  const msgText = `📢 <b>ARENA E'LONI</b>\n\n${moderation.escapeHtml(text)}`;
  const adminChatId = ctx.chat.id;

  await ctx.reply(`⏳ ${userIds.length} ta foydalanuvchiga e'lon yuborilmoqda...`);

  // Telegraf handler timeout (90s) ga tushmaslik uchun fonda ishlaydi.
  (async () => {
    let sent = 0;
    let failed = 0;
    for (const targetId of userIds) {
      try {
        await bot.telegram.sendMessage(targetId, msgText, { parse_mode: 'HTML' });
        sent += 1;
      } catch {
        failed += 1;
      }
      await delay(40);
    }
    await bot.telegram.sendMessage(
      adminChatId,
      `✅ <b>E'lon yakunlandi!</b>\n\n• Yetkazildi: <b>${sent}</b>\n• Xatolik: <b>${failed}</b>`,
      { parse_mode: 'HTML' }
    );
  })().catch((err) => logger.error(`Broadcast xatolik: ${err.message}`));
  return true;
};

const handleNewTopicInput = async (ctx) => {
  const userId = ctx.from.id;
  if (!isAwaitingNewTopic(userId) || !isAdmin(userId)) {
    clearAdminInputStates(userId);
    return false;
  }

  if (typeof ctx.message?.text !== 'string') {
    await ctx.reply('⚠️ Iltimos, mavzu matnini yuboring (yoki /cancel bosing).');
    return true;
  }

  const text = ctx.message.text.trim();
  if (text === '/cancel') {
    clearAdminInputStates(userId);
    await ctx.reply("❌ Mavzu qo'shish bekor qilindi.");
    return true;
  }

  if (text.length < 5 || text.length > 200) {
    await ctx.reply("⚠️ Mavzu 5 dan 200 belgigacha bo'lishi kerak.");
    return true;
  }

  clearAdminInputStates(userId);
  await models.addTopic(text, 'Admin');
  await ctx.reply(`✅ Yangi mavzu bazaga qo'shildi:\n📌 <i>${moderation.escapeHtml(text)}</i>`, {
    parse_mode: 'HTML'
  });
  return true;
};

const handleTopicEditInput = async (ctx) => {
  const userId = ctx.from.id;
  const topicId = awaitingTopicEdit.get(String(userId));
  if (!topicId || !isAdmin(userId)) {
    clearAdminInputStates(userId);
    return false;
  }

  if (typeof ctx.message?.text !== 'string') {
    await ctx.reply('⚠️ Iltimos, yangi mavzu matnini yuboring (yoki /cancel bosing).');
    return true;
  }

  const text = ctx.message.text.trim();
  if (text === '/cancel') {
    clearAdminInputStates(userId);
    await ctx.reply('❌ Tahrirlash bekor qilindi.');
    return true;
  }

  if (text.length < 5 || text.length > 200) {
    await ctx.reply("⚠️ Mavzu 5 dan 200 belgigacha bo'lishi kerak (yoki /cancel).");
    return true;
  }

  clearAdminInputStates(userId);
  try {
    await models.updateTopicTitle(topicId, text);
  } catch (err) {
    if (err?.code === 11000) {
      await ctx.reply('⚠️ Bunday nomli mavzu allaqachon mavjud.');
      return true;
    }
    throw err;
  }
  await ctx.reply(`✅ Mavzu #${topicId} yangilandi:\n📌 <i>${moderation.escapeHtml(text)}</i>`, {
    parse_mode: 'HTML'
  });
  return true;
};

const sendUserInspection = async (ctx, targetId, editExisting, backPage) => {
  const [user, reportCount] = await Promise.all([
    models.getUserStats(targetId),
    models.getUserReportCount(targetId)
  ]);

  if (!user) {
    return ctx.reply(`⚠️ Foydalanuvchi topilmadi: <code>${targetId}</code>`, { parse_mode: 'HTML' });
  }

  const banStatus = user.is_banned
    ? `🚫 Bloklangan (${moderation.escapeHtml(user.ban_reason || '-')})`
    : '✅ Faol';

  const text =
    '👤 <b>FOYDALANUVCHI PROFILI</b>\n\n' +
    `🆔 ID: <code>${user.user_id}</code>\n` +
    `📛 Ism: ${moderation.escapeHtml(user.first_name || '-')}${user.username ? ` (@${moderation.escapeHtml(user.username)})` : ''}\n` +
    `🎖 Unvon: ${ranks.getRankByElo(user.elo_rating)}\n` +
    `⚡ ELO: <code>${user.elo_rating}</code> (O'rin #${user.rank})\n` +
    `📊 Statistika: ${user.wins}G / ${user.losses}M / ${user.draws}D\n` +
    `🚨 Shikoyatlar: ${reportCount}\n` +
    `🔒 Holat: ${banStatus}`;

  const bp = backPage !== undefined && backPage !== null ? String(backPage) : 'x';
  const toggleBtn = user.is_banned
    ? { text: '🔓 Bandan chiqarish', callback_data: `admin_toggle_ban_${user.user_id}_${bp}` }
    : { text: '🔨 Bloklash', callback_data: `admin_toggle_ban_${user.user_id}_${bp}` };

  const keyboard = [
    [
      { text: '➕ +25 ELO', callback_data: `admin_elo_${user.user_id}_25_${bp}` },
      { text: '➖ -25 ELO', callback_data: `admin_elo_${user.user_id}_-25_${bp}` }
    ],
    [
      { text: '➕ +100 ELO', callback_data: `admin_elo_${user.user_id}_100_${bp}` },
      { text: '➖ -100 ELO', callback_data: `admin_elo_${user.user_id}_-100_${bp}` }
    ],
    [toggleBtn, { text: '🧹 Navbatdan chiqarish', callback_data: `admin_kickq_${user.user_id}` }]
  ];

  keyboard.push([
    bp !== 'x'
      ? { text: '⬅️ Foydalanuvchilar', callback_data: `admin_users_${bp}` }
      : { text: '⬅️ Admin menyu', callback_data: 'admin_refresh' }
  ]);

  const extra = { parse_mode: 'HTML', reply_markup: { inline_keyboard: keyboard } };

  if (editExisting && ctx.callbackQuery) {
    return ctx.editMessageText(text, extra).catch(() => {});
  }
  return ctx.reply(text, extra);
};

const sendDatabaseBackup = async (ctx) => {
  try {
    const dump = await db.exportAllCollections();
    const jsonBuffer = Buffer.from(JSON.stringify(dump, null, 2), 'utf8');
    const dateStr = new Date().toISOString().slice(0, 10);
    return await ctx.replyWithDocument({
      source: jsonBuffer,
      filename: `mongodb_backup_${dateStr}.json`
    });
  } catch (err) {
    return ctx.reply(`⚠️ Backup yuborishda xatolik: ${err.message}`);
  }
};

const registerAdminHandlers = (bot) => {
  bot.command('admin', (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    clearAdminInputStates(ctx.from.id);
    return sendAdminMenu(ctx, false);
  });

  bot.command('backup', (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    return sendDatabaseBackup(ctx);
  });

  bot.command('banned', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const rows = await models.getBannedUsers(20);
    if (!rows?.length) return ctx.reply("✅ Bloklanganlar yo'q.");
    const text = rows
      .map((r) => `• <code>${r.user_id}</code> (${moderation.escapeHtml(r.first_name || '')})`)
      .join('\n');
    return ctx.reply(`🚫 <b>Bloklanganlar:</b>\n${text}`, { parse_mode: 'HTML' });
  });

  bot.command('user', (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || Number.isNaN(Number(parts[1]))) {
      return ctx.reply('Foydalanish: /user <user_id>');
    }
    return sendUserInspection(ctx, Number(parts[1]), false, 'x');
  });

  bot.command('ban', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || Number.isNaN(Number(parts[1]))) {
      return ctx.reply('Foydalanish: /ban <user_id> [sabab]');
    }
    const targetId = Number(parts[1]);
    const reason = parts.slice(2).join(' ') || 'Admin tomonidan bloklandi';
    await models.banUser(targetId, reason);
    logger.security(`Admin ${ctx.from.id} banned user ${targetId} (${reason})`);
    bot.telegram
      .sendMessage(targetId, `🚫 Siz admin tomonidan bloklandingiz. Sabab: ${reason}`)
      .catch(() => {});
    return ctx.reply(`🔨 Foydalanuvchi (<code>${targetId}</code>) bloklandi.`, { parse_mode: 'HTML' });
  });

  bot.command('unban', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || Number.isNaN(Number(parts[1]))) {
      return ctx.reply('Foydalanish: /unban <user_id>');
    }
    const targetId = Number(parts[1]);
    await models.unbanUser(targetId);
    logger.info(`Admin ${ctx.from.id} unbanned user ${targetId}`);
    return ctx.reply(`✅ Foydalanuvchi (<code>${targetId}</code>) bandan chiqarildi.`, {
      parse_mode: 'HTML'
    });
  });

  bot.command('setelo', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 3 || Number.isNaN(Number(parts[1])) || Number.isNaN(Number(parts[2]))) {
      return ctx.reply('Foydalanish: /setelo <user_id> <yangi_elo>');
    }
    const targetId = Number(parts[1]);
    const newElo = Number(parts[2]);
    const eloRes = await models.setUserElo(targetId, newElo);
    if (!eloRes.matchedCount) return ctx.reply('⚠️ Bunday foydalanuvchi topilmadi.');
    logger.info(`Admin ${ctx.from.id} set ELO for ${targetId} to ${newElo}`);
    return ctx.reply(
      `✅ <code>${targetId}</code> uchun ELO <b>${Math.max(0, Math.round(newElo))}</b> ga o'zgartirildi.`,
      { parse_mode: 'HTML' }
    );
  });

  bot.command('setstats', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 6) {
      return ctx.reply('Foydalanish: /setstats <user_id> <wins> <losses> <draws> <elo>');
    }
    if (parts.slice(1, 6).some((p) => Number.isNaN(Number(p)))) {
      return ctx.reply('⚠️ Barcha qiymatlar son bo\'lishi kerak.');
    }
    const res = await models.setUserFullStats(parts[1], parts[2], parts[3], parts[4], parts[5]);
    if (!res.matchedCount) return ctx.reply('⚠️ Bunday foydalanuvchi topilmadi.');
    return ctx.reply('✅ Foydalanuvchi statistikasi yangilandi.');
  });

  bot.command('setduration', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || Number.isNaN(Number(parts[1]))) {
      return ctx.reply('Foydalanish: /setduration <soniya>');
    }
    const sec = await settingsManager.setDebateDurationSec(parts[1]);
    return ctx.reply(`✅ Bahs vaqti ${sec} soniyaga o'zgartirildi.`);
  });

  bot.command('setelorules', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 4) return ctx.reply('Foydalanish: /setelorules <win> <loss> <draw>');
    if (parts.slice(1, 4).some((p) => Number.isNaN(Number(p)))) {
      return ctx.reply('⚠️ Qiymatlar son bo\'lishi kerak. Masalan: /setelorules 25 -15 5');
    }
    await settingsManager.setEloRewards(parts[1], parts[2], parts[3]);
    return ctx.reply('✅ ELO qoidalari yangilandi.');
  });

  bot.command('setteam', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 3) return ctx.reply('Foydalanish: /setteam <min> <max>');
    if (Number.isNaN(Number(parts[1])) || Number.isNaN(Number(parts[2]))) {
      return ctx.reply('⚠️ Qiymatlar son bo\'lishi kerak. Masalan: /setteam 3 7');
    }
    const s = await settingsManager.setTeamLimits(parts[1], parts[2]);
    return ctx.reply(`✅ Guruh jamoa limiti yangilandi: min ${s.minTeamSize}, max ${s.maxTeamSize}`);
  });

  bot.command('addadmin', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || Number.isNaN(Number(parts[1]))) {
      return ctx.reply('Foydalanish: /addadmin <user_id>');
    }
    await settingsManager.addAdmin(parts[1]);
    logger.security(`Admin ${ctx.from.id} added admin ${parts[1]}`);
    return ctx.reply(`✅ Yangi admin qo'shildi: <code>${parts[1]}</code>`, { parse_mode: 'HTML' });
  });

  bot.command('removeadmin', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.message.text.trim().split(/\s+/);
    if (parts.length < 2 || Number.isNaN(Number(parts[1]))) {
      return ctx.reply('Foydalanish: /removeadmin <user_id>');
    }
    await settingsManager.removeAdmin(parts[1]);
    logger.security(`Admin ${ctx.from.id} removed admin ${parts[1]}`);
    return ctx.reply(`✅ Admin olib tashlandi: <code>${parts[1]}</code>`, { parse_mode: 'HTML' });
  });

  bot.action('noop_users_page', (ctx) => ctx.answerCbQuery());

  bot.action('admin_refresh', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return sendAdminMenu(ctx, true);
  });

  bot.action(/^admin_users_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return showUsersList(ctx, Number(ctx.match[1]));
  });

  bot.action(/^admin_user_view_(\d+)_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return sendUserInspection(ctx, Number(ctx.match[1]), true, Number(ctx.match[2]));
  });

  bot.action(/^admin_elo_(\d+)_(-?\d+)_(x|\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const targetId = Number(ctx.match[1]);
    const delta = Number(ctx.match[2]);
    const backPage = ctx.match[3];

    const newElo = await models.adjustUserElo(targetId, delta);
    logger.info(`Admin ${ctx.from.id} adjusted ELO for ${targetId} by ${delta} -> ${newElo}`);
    await ctx.answerCbQuery(`⚡ ELO: ${delta >= 0 ? '+' : ''}${delta} (Yangi: ${newElo})`);
    return sendUserInspection(ctx, targetId, true, backPage);
  });

  bot.action(/^admin_toggle_ban_(\d+)_(x|\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const targetId = Number(ctx.match[1]);
    const backPage = ctx.match[2];

    const banInfo = await models.isUserBanned(targetId);
    if (banInfo.banned) {
      await models.unbanUser(targetId);
    } else {
      await models.banUser(targetId, 'Admin tomonidan bloklandi');
    }
    logger.security(`Admin ${ctx.from.id} ${banInfo.banned ? 'unbanned' : 'banned'} ${targetId}`);
    await ctx.answerCbQuery(banInfo.banned ? '🔓 Bandan chiqarildi!' : '🔨 Bloklandi!');
    return sendUserInspection(ctx, targetId, true, backPage);
  });

  bot.action('admin_toggle_maintenance', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const on = await settingsManager.toggleMaintenanceMode();
    await ctx.answerCbQuery(on ? '🔴 Texnik rejim yoqildi' : "🟢 Texnik rejim o'chirildi");
    return sendAdminMenu(ctx, true);
  });

  bot.action('admin_settings', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return showSettingsMenu(ctx);
  });

  bot.action(/^admin_dur_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const sec = await settingsManager.setDebateDurationSec(ctx.match[1]);
    await ctx.answerCbQuery(`⏱ Vaqt: ${sec}s`);
    return showSettingsMenu(ctx);
  });

  bot.action('admin_backup', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery('💾 Yuborilmoqda...');
    return sendDatabaseBackup(ctx);
  });

  bot.action('admin_banned_list', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return showBannedList(ctx);
  });

  bot.action(/^admin_unban_list_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await models.unbanUser(Number(ctx.match[1]));
    await ctx.answerCbQuery('🔓 Bandan chiqarildi!');
    return showBannedList(ctx);
  });

  bot.action(/^admin_topics_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return showTopicsManager(ctx, Number(ctx.match[1]));
  });

  bot.action(/^admin_topic_detail_(\d+)_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return showTopicDetail(ctx, Number(ctx.match[1]), Number(ctx.match[2]));
  });

  bot.action(/^admin_toggle_topic_(\d+)_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const topicId = Number(ctx.match[1]);
    const page = Number(ctx.match[2]);
    const newState = await models.toggleTopicActive(topicId);
    await ctx.answerCbQuery(newState ? '✅ Mavzu yoqildi' : "🚫 Mavzu o'chirildi");
    return showTopicDetail(ctx, topicId, page);
  });

  bot.action(/^admin_edit_topic_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    clearAdminInputStates(ctx.from.id);
    awaitingTopicEdit.set(String(ctx.from.id), Number(ctx.match[1]));
    await ctx.answerCbQuery();
    return ctx.reply('✏️ Yangi mavzu matnini yuboring (yoki /cancel):');
  });

  bot.action(/^admin_delete_topic_(\d+)_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const topicId = Number(ctx.match[1]);
    const page = Number(ctx.match[2]);
    await models.deleteTopic(topicId);
    await ctx.answerCbQuery("🗑 Mavzu o'chirildi");
    return showTopicsManager(ctx, page);
  });

  bot.action('admin_add_topic', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    clearAdminInputStates(ctx.from.id);
    awaitingNewTopic.add(String(ctx.from.id));
    await ctx.answerCbQuery();
    return ctx.reply("➕ Yangi bahs mavzusini yuboring (bekor qilish uchun /cancel):");
  });

  bot.action('admin_active_debates', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return showActiveDebates(ctx);
  });

  bot.action(/^admin_force_close_([a-f0-9]+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const closed = await debateManager.forceCloseSession(bot, ctx.match[1]);
    await ctx.answerCbQuery(closed ? "🛑 Bahs to'xtatildi" : 'Allaqachon yakunlangan');
    return showActiveDebates(ctx);
  });

  bot.action(/^admin_force_close_grp_([a-f0-9]+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const closed = await groupMatchManager.forceCloseGroupMatch(bot, ctx.match[1]);
    await ctx.answerCbQuery(closed ? "🛑 Guruh bahsi to'xtatildi" : 'Allaqachon yakunlangan');
    return showActiveDebates(ctx);
  });

  bot.action(/^admin_kickq_(\d+)$/, (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const removed = matchmaker.leaveQueue(Number(ctx.match[1]));
    return ctx.answerCbQuery(removed ? '🧹 Navbatdan chiqarildi' : 'Navbatda emas', {
      show_alert: true
    });
  });

  bot.action('admin_suggestions', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return showNextSuggestion(ctx);
  });

  bot.action(/^admin_approve_sug_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const sug = await models.approveTopicSuggestion(Number(ctx.match[1]));
    if (sug?.user_id) {
      bot.telegram
        .sendMessage(sug.user_id, `🎉 Taklifingiz tasdiqlandi:\n📌 ${sug.title}`)
        .catch(() => {});
    }
    await ctx.answerCbQuery("✅ Mavzu qo'shildi!");
    return showNextSuggestion(ctx);
  });

  bot.action(/^admin_reject_sug_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await models.rejectTopicSuggestion(Number(ctx.match[1]));
    await ctx.answerCbQuery('❌ Rad etildi');
    return showNextSuggestion(ctx);
  });

  bot.action('admin_reports', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await ctx.answerCbQuery();
    return showNextReport(ctx);
  });

  bot.action(/^admin_ban_report_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    const reportId = Number(ctx.match[1]);
    const rep = await models.getReportById(reportId);
    if (!rep) return ctx.answerCbQuery('Shikoyat topilmadi.', { show_alert: true });

    await models.banUser(rep.reported_user_id, 'Bahs qoidalarini buzganlik uchun');
    await models.resolveReport(reportId, 'BANNED');
    bot.telegram
      .sendMessage(rep.reported_user_id, '🚫 Hisobingiz admin tomonidan bloklandi.')
      .catch(() => {});
    await ctx.answerCbQuery('🔨 Bloklandi!');
    return showNextReport(ctx);
  });

  bot.action(/^admin_dismiss_report_(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    await models.resolveReport(Number(ctx.match[1]), 'DISMISSED');
    await ctx.answerCbQuery('✅ Yopildi');
    return showNextReport(ctx);
  });

  bot.action('admin_broadcast', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery("Ruxsat yo'q", { show_alert: true });
    clearAdminInputStates(ctx.from.id);
    awaitingBroadcast.add(String(ctx.from.id));
    await ctx.answerCbQuery();
    return ctx.reply(
      "📢 <b>Barcha foydalanuvchilarga yuboriladigan xabarni kiriting:</b>\n(Bekor qilish uchun /cancel)",
      { parse_mode: 'HTML' }
    );
  });
};

module.exports = {
  registerAdminHandlers,
  isAwaitingBroadcast,
  isAwaitingNewTopic,
  isAwaitingTopicEdit,
  clearAdminInputStates,
  handleBroadcastInput,
  handleNewTopicInput,
  handleTopicEditInput
};
