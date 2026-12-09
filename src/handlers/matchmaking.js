'use strict';

const models = require('../database/models');
const matchmaker = require('../services/matchmaker');
const debateManager = require('../services/debateManager');
const moderation = require('../utils/moderation');
const startHandler = require('./start');

const TOPICS_PER_PAGE = 5;

const buildTopicsKeyboard = (topics, page, queueCounts) => {
  const totalPages = Math.max(1, Math.ceil(topics.length / TOPICS_PER_PAGE));
  const currentPage = Math.max(0, Math.min(page, totalPages - 1));
  const startIdx = currentPage * TOPICS_PER_PAGE;
  const slice = topics.slice(startIdx, startIdx + TOPICS_PER_PAGE);

  const rows = [[{ text: '⚡ Tezkor bahs (Tasodifiy mavzu)', callback_data: 'quick_match' }]];

  slice.forEach((topic, i) => {
    const qInfo = queueCounts[String(topic.id)];
    const suffix = qInfo?.total > 0 ? ` (⏳ ${qInfo.total})` : '';
    rows.push([
      {
        text: `${startIdx + i + 1}. ${topic.title}${suffix}`,
        callback_data: `topic_select_${topic.id}`
      }
    ]);
  });

  if (totalPages > 1) {
    const navRow = [];
    if (currentPage > 0) {
      navRow.push({ text: '⬅️ Oldingi', callback_data: `topics_page_${currentPage - 1}` });
    }
    navRow.push({ text: `${currentPage + 1} / ${totalPages}`, callback_data: 'noop_page' });
    if (currentPage < totalPages - 1) {
      navRow.push({ text: 'Keyingi ➡️', callback_data: `topics_page_${currentPage + 1}` });
    }
    rows.push(navRow);
  }

  return { inline_keyboard: rows };
};

const showTopicList = async (ctx, page, editExisting) => {
  const userId = ctx.from.id;

  if (matchmaker.isUserInActiveDebate(userId)) {
    return ctx.reply('⚠️ Siz hozir faol bahsdasiz! Avval joriy bahsni yakunlang.');
  }

  if (matchmaker.isUserInQueue(userId)) {
    return ctx.reply(
      '⏳ Siz allaqachon raqib qidirish navbatidasiz. Avval joriy qidiruvni bekor qiling.',
      {
        reply_markup: {
          inline_keyboard: [[{ text: '❌ Bekor qilish', callback_data: 'cancel_queue' }]]
        }
      }
    );
  }

  startHandler.clearTopicSuggestionState(userId);

  const topics = await models.getActiveTopics();
  if (!topics?.length) {
    return ctx.reply('⚠️ Hozircha faol bahs mavzulari mavjud emas.');
  }

  const queueCounts = matchmaker.getTopicQueueCounts();
  const qStats = matchmaker.getQueueStats();

  const text =
    '⚔️ <b>Bahs mavzusini tanlang:</b>\n' +
    '<i>(⏳ raqami — shu mavzuda kutayotganlar soni)</i>\n' +
    `👥 Hozir navbatda: <b>${qStats.totalWaiting}</b> | Faol bahsda: <b>${qStats.activeDebaters}</b>`;

  const extra = {
    parse_mode: 'HTML',
    reply_markup: buildTopicsKeyboard(topics, page || 0, queueCounts)
  };

  if (editExisting && ctx.callbackQuery) {
    try {
      return await ctx.editMessageText(text, extra);
    } catch {
      return ctx.reply(text, extra);
    }
  }
  return ctx.reply(text, extra);
};

const handleQuickMatch = async (bot, ctx) => {
  const userId = ctx.from.id;
  const chatId = ctx.chat.id;
  const result = matchmaker.findQuickMatch(userId, chatId);

  if (result.status === 'ALREADY_IN_DEBATE') {
    return ctx.answerCbQuery('Siz hozir faol bahsdasiz!', { show_alert: true });
  }
  if (result.status === 'ALREADY_IN_QUEUE') {
    return ctx.answerCbQuery('Siz allaqachon navbatdasiz!', { show_alert: true });
  }

  if (result.status === 'MATCHED') {
    const topic = await models.getTopicById(result.topicId);
    if (!topic || !topic.is_active) {
      // Raqib navbatdan allaqachon olingan edi: u jimgina yo'qolib qolmasligi uchun xabar beramiz.
      const opp = result.userFor.userId === Number(userId) ? result.userAgainst : result.userFor;
      bot.telegram
        .sendMessage(
          opp.chatId,
          "⚠️ Tanlangan mavzu endi mavjud emas, qidiruv bekor qilindi. Iltimos, qaytadan \"⚔️ Bahsga qo'shilish\" ni bosing."
        )
        .catch(() => {});
      return ctx.answerCbQuery('Mavzu topilmadi yoki o\'chirilgan. Qayta urinib ko\'ring.', {
        show_alert: true
      });
    }
    await ctx.answerCbQuery('⚡ Tezkor raqib topildi!');
    await ctx.editMessageText('⚡ Tezkor bahs: raqib topildi! Bahs boshlanmoqda...').catch(() => {});
    return debateManager.startDebate(bot, result.userFor, result.userAgainst, topic);
  }

  const topics = await models.getActiveTopics();
  if (!topics?.length) {
    return ctx.answerCbQuery('Faol mavzular topilmadi.', { show_alert: true });
  }

  const randomTopic = topics[Math.floor(Math.random() * topics.length)];
  const randomStance = Math.random() < 0.5 ? 'FOR' : 'AGAINST';
  const waitMsgId = ctx.callbackQuery?.message?.message_id ?? null;

  const qRes = matchmaker.joinOrMatch(userId, chatId, randomTopic.id, randomStance, waitMsgId);
  if (qRes.status === 'MATCHED') {
    await ctx.answerCbQuery('Raqib topildi!');
    return debateManager.startDebate(bot, qRes.userFor, qRes.userAgainst, randomTopic);
  }

  const stanceText =
    randomStance === 'FOR' ? "👍 Ha / Qo'shilaman (FOR)" : "👎 Yo'q / Qarshiman (AGAINST)";

  await ctx.answerCbQuery('Tasodifiy mavzu tanlandi');
  return ctx
    .editMessageText(
      '⚡ <b>Tezkor bahs navbati</b>\n\n' +
        `📌 <b>Mavzu:</b> ${moderation.escapeHtml(randomTopic.title)}\n` +
        `🎯 <b>Pozitsiyangiz:</b> ${stanceText}\n\n` +
        'Raqib qidirilmoqda... ⏳',
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '❌ Bekor qilish', callback_data: 'cancel_queue' }]]
        }
      }
    )
    .catch(() => {});
};

const registerMatchmakingHandlers = (bot) => {
  bot.hears("⚔️ Bahsga qo'shilish", async (ctx) => {
    await models.registerOrGetUser(ctx.from.id, ctx.from.username, ctx.from.first_name);
    return showTopicList(ctx, 0, false);
  });

  bot.action('debate_again', async (ctx) => {
    await ctx.answerCbQuery();
    return showTopicList(ctx, 0, false);
  });

  bot.action('quick_match', (ctx) => handleQuickMatch(bot, ctx));
  bot.action('noop_page', (ctx) => ctx.answerCbQuery());

  bot.action(/^topics_page_(\d+)$/, async (ctx) => {
    const page = Number(ctx.match[1]);
    await ctx.answerCbQuery();
    return showTopicList(ctx, page, true);
  });

  bot.action(/^topic_select_(\d+)$/, async (ctx) => {
    const topicId = Number(ctx.match[1]);
    const userId = ctx.from.id;

    if (matchmaker.isUserInActiveDebate(userId)) {
      return ctx.answerCbQuery('Siz hozir faol bahsdasiz!', { show_alert: true });
    }
    if (matchmaker.isUserInQueue(userId)) {
      return ctx.answerCbQuery('Siz allaqachon navbatdasiz!', { show_alert: true });
    }

    const topic = await models.getTopicById(topicId);
    if (!topic || !topic.is_active) {
      return ctx.answerCbQuery('Bu mavzu topilmadi.', { show_alert: true });
    }

    const queueCounts = matchmaker.getTopicQueueCounts();
    const qInfo = queueCounts[String(topic.id)] || { FOR: 0, AGAINST: 0 };

    const forLabel = `👍 Ha / Qo'shilaman (FOR)${qInfo.AGAINST > 0 ? ' ⚡ Raqib bor!' : ''}`;
    const againstLabel = `👎 Yo'q / Qarshiman (AGAINST)${qInfo.FOR > 0 ? ' ⚡ Raqib bor!' : ''}`;

    await ctx.answerCbQuery();
    const text =
      '📌 <b>Tanlangan mavzu:</b>\n' +
      `<i>${moderation.escapeHtml(topic.title)}</i>\n\n` +
      '🎯 <b>Pozitsiyangizni tanlang:</b>';

    return ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: forLabel, callback_data: `stance_${topic.id}_FOR` }],
          [{ text: againstLabel, callback_data: `stance_${topic.id}_AGAINST` }],
          [{ text: "🤝 Do'st bilan duel (Havola olish)", callback_data: `duel_create_${topic.id}` }],
          [{ text: '⬅️ Mavzularga qaytish', callback_data: 'topics_page_0' }]
        ]
      }
    });
  });

  bot.action(/^duel_create_(\d+)$/, async (ctx) => {
    const topicId = Number(ctx.match[1]);
    await ctx.answerCbQuery();
    return startHandler.createDuelInvite(bot, ctx, topicId);
  });

  bot.action(/^stance_(\d+)_(FOR|AGAINST)$/, async (ctx) => {
    const topicId = Number(ctx.match[1]);
    const stance = ctx.match[2];
    const userId = ctx.from.id;
    const chatId = ctx.chat.id;

    const topic = await models.getTopicById(topicId);
    if (!topic || !topic.is_active) {
      return ctx.answerCbQuery('Mavzu topilmadi.', { show_alert: true });
    }

    const waitMsgId = ctx.callbackQuery?.message?.message_id ?? null;
    const result = matchmaker.joinOrMatch(userId, chatId, topicId, stance, waitMsgId);

    if (result.status === 'ALREADY_IN_DEBATE') {
      return ctx.answerCbQuery('Siz hozir faol bahsdasiz!', { show_alert: true });
    }
    if (result.status === 'ALREADY_IN_QUEUE') {
      return ctx.answerCbQuery('Siz allaqachon navbatdasiz!', { show_alert: true });
    }

    if (result.status === 'QUEUED') {
      const stanceText =
        stance === 'FOR' ? "👍 Ha / Qo'shilaman (FOR)" : "👎 Yo'q / Qarshiman (AGAINST)";
      await ctx.answerCbQuery("Navbatga qo'shildingiz!");
      return ctx.editMessageText(
        `📌 <b>Mavzu:</b> ${moderation.escapeHtml(topic.title)}\n` +
          `🎯 <b>Pozitsiyangiz:</b> ${stanceText}\n\n` +
          'Raqib qidirilmoqda... ⏳',
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: '❌ Bekor qilish', callback_data: 'cancel_queue' }]]
          }
        }
      );
    }

    if (result.status === 'MATCHED') {
      await ctx.answerCbQuery('Raqib topildi!');
      return debateManager.startDebate(bot, result.userFor, result.userAgainst, topic);
    }
  });

  bot.action('cancel_queue', async (ctx) => {
    const removed = matchmaker.leaveQueue(ctx.from.id);
    if (!removed) {
      await ctx.answerCbQuery('Siz navbatda emassiz.', { show_alert: true });
      return ctx.editMessageText('ℹ️ Qidiruv allaqachon yakunlangan.').catch(() => {});
    }

    await ctx.answerCbQuery('Bekor qilindi');
    return ctx.editMessageText('❌ Raqib qidirish bekor qilindi.');
  });
};

module.exports = {
  registerMatchmakingHandlers
};
