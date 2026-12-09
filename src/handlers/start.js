'use strict';

const crypto = require('crypto');
const { Markup } = require('telegraf');
const models = require('../database/models');
const matchmaker = require('../services/matchmaker');
const debateManager = require('../services/debateManager');
const moderation = require('../utils/moderation');
const adminHandler = require('./admin');

const DUEL_TTL_MS = 30 * 60 * 1000;

const awaitingTopicSuggestion = new Set();
const pendingDuels = new Map();
let cachedBotUsername = null;

const setBotUsername = (username) => {
  cachedBotUsername = username;
};

const getMainKeyboard = () =>
  Markup.keyboard([
    ["⚔️ Bahsga qo'shilish", '🏆 Reyting'],
    ['📊 Mening statistikam', '💡 Mavzu taklif qilish']
  ]).resize();

const createDuelInvite = async (bot, ctx, topicId) => {
  const userId = ctx.from.id;
  if (matchmaker.isUserInActiveDebate(userId)) {
    return ctx.reply('⚠️ Siz hozir faol bahsdasiz!');
  }

  const topic = await models.getTopicById(topicId);
  if (!topic) {
    return ctx.reply('⚠️ Mavzu topilmadi.');
  }

  const nowTs = Date.now();
  for (const [id, d] of pendingDuels.entries()) {
    if (nowTs - d.createdAt > DUEL_TTL_MS) pendingDuels.delete(id);
  }

  const duelId = crypto.randomBytes(6).toString('hex');
  const creatorStance = Math.random() < 0.5 ? 'FOR' : 'AGAINST';
  pendingDuels.set(duelId, {
    creatorId: Number(userId),
    creatorChatId: Number(ctx.chat.id),
    topic,
    stance: creatorStance,
    createdAt: Date.now()
  });

  const link = cachedBotUsername
    ? `https://t.me/${cachedBotUsername}?start=duel_${duelId}`
    : `/start duel_${duelId}`;

  return ctx.reply(
    "🤝 <b>DO'ST BILAN DUEL HAVOLASI</b>\n\n" +
      `📌 <b>Mavzu:</b> ${moderation.escapeHtml(topic.title)}\n` +
      "🔗 Quyidagi havolani do'stingizga yuboring. U bosishi bilan 1v1 bahs boshlanadi:\n\n" +
      `<code>${moderation.escapeHtml(link)}</code>`,
    { parse_mode: 'HTML' }
  );
};

const handleDuelJoin = async (bot, ctx, duelId) => {
  const duel = pendingDuels.get(duelId);
  if (!duel || Date.now() - duel.createdAt > DUEL_TTL_MS) {
    pendingDuels.delete(duelId);
    return ctx.reply('⚠️ Bu duel havolasi eskirgan yoki allaqachon ishlatilgan.');
  }
  if (Number(ctx.from.id) === duel.creatorId) {
    return ctx.reply(
      "⚠️ O'zingiz bilan o'zingiz duel o'ynay olmaysiz! Havolani do'stingizga yuboring."
    );
  }
  if (
    matchmaker.isUserInActiveDebate(ctx.from.id) ||
    matchmaker.isUserInActiveDebate(duel.creatorId)
  ) {
    return ctx.reply('⚠️ Ishtirokchilardan biri hozir boshqa faol bahsda.');
  }

  pendingDuels.delete(duelId);

  // Ikkala ishtirokchi ham navbatda qolib ketmasligi kerak (aks holda ikkinchi marta match bo'lib qolardi)
  matchmaker.leaveQueue(duel.creatorId);
  matchmaker.leaveQueue(ctx.from.id);

  const creatorEntry = {
    userId: duel.creatorId,
    chatId: duel.creatorChatId,
    topicId: duel.topic.id,
    stance: duel.stance
  };
  const friendEntry = {
    userId: Number(ctx.from.id),
    chatId: Number(ctx.chat.id),
    topicId: duel.topic.id,
    stance: duel.stance === 'FOR' ? 'AGAINST' : 'FOR'
  };

  const userFor = duel.stance === 'FOR' ? creatorEntry : friendEntry;
  const userAgainst = duel.stance === 'AGAINST' ? creatorEntry : friendEntry;

  return debateManager.startDebate(bot, userFor, userAgainst, duel.topic);
};

const sendWelcome = async (ctx) => {
  const user = ctx.from;
  await models.registerOrGetUser(user.id, user.username, user.first_name);
  const name = moderation.escapeHtml(user.first_name || 'Bahschi');
  const welcomeText =
    `🎙 <b>Anonim Bahs Arenasiga xush kelibsiz, ${name}!</b>\n\n` +
    "Bu yerda siz tasodifiy raqib yoki do'stingiz bilan <b>jonli bahs</b> olib borasiz, guruhlarda esa <b>Mini App + jamoaviy Voice Chat</b> da bellashasiz.\n" +
    "Bahs yakunida <b>AI Hakam</b> g'olibni e'lon qiladi va ELO reyting beradi.\n\n" +
    "👇 Quyidagi menyudan kerakli bo'limni tanlang:";

  return ctx.reply(welcomeText, {
    parse_mode: 'HTML',
    reply_markup: getMainKeyboard().reply_markup
  });
};

const isAwaitingTopicSuggestion = (userId) => awaitingTopicSuggestion.has(String(userId));
const clearTopicSuggestionState = (userId) => awaitingTopicSuggestion.delete(String(userId));

const registerStartHandlers = (bot) => {
  bot.start(async (ctx) => {
    clearTopicSuggestionState(ctx.from.id);
    const payload = ctx.startPayload || '';
    if (payload.startsWith('duel_')) {
      const duelId = payload.slice(5);
      await models.registerOrGetUser(ctx.from.id, ctx.from.username, ctx.from.first_name);
      return handleDuelJoin(bot, ctx, duelId);
    }
    return sendWelcome(ctx);
  });

  bot.command('menu', (ctx) => {
    clearTopicSuggestionState(ctx.from.id);
    return sendWelcome(ctx);
  });

  bot.hears('💡 Mavzu taklif qilish', (ctx) => {
    if (matchmaker.isUserInActiveDebate(ctx.from.id)) {
      return ctx.reply('⚠️ Siz hozir faol bahsdasiz! Avval bahsni yakunlang.');
    }
    if (matchmaker.isUserInQueue(ctx.from.id)) {
      return ctx.reply('⏳ Siz hozir raqib kutmoqdasiz. Avval navbatni bekor qiling.');
    }

    awaitingTopicSuggestion.add(String(ctx.from.id));
    return ctx.reply(
      '💡 <b>Yangi bahs mavzusini taklif qiling!</b>\n\n' +
        'Mavzuni savol ko\'rinishida yuboring (masalan: <i>"Kitob o\'qish yaxshimi yoki kino ko\'rish?"</i>).\n' +
        "Bekor qilish uchun /cancel buyrug'ini bosing.",
      { parse_mode: 'HTML' }
    );
  });

  bot.command('cancel', (ctx) => {
    // Admin kutish holatlari (broadcast / yangi mavzu / tahrirlash) ham shu yerda bekor qilinadi,
    // aks holda keyingi oddiy xabar barcha foydalanuvchilarga e'lon sifatida ketib qolishi mumkin.
    if (
      adminHandler.isAwaitingBroadcast(ctx.from.id) ||
      adminHandler.isAwaitingNewTopic(ctx.from.id) ||
      adminHandler.isAwaitingTopicEdit(ctx.from.id)
    ) {
      adminHandler.clearAdminInputStates(ctx.from.id);
      return ctx.reply('❌ Admin amali bekor qilindi.');
    }
    if (isAwaitingTopicSuggestion(ctx.from.id)) {
      clearTopicSuggestionState(ctx.from.id);
      return ctx.reply('❌ Mavzu taklif qilish bekor qilindi.', {
        reply_markup: getMainKeyboard().reply_markup
      });
    }
    if (matchmaker.isUserInQueue(ctx.from.id)) {
      matchmaker.leaveQueue(ctx.from.id);
      return ctx.reply('❌ Qidiruv bekor qilindi.', {
        reply_markup: getMainKeyboard().reply_markup
      });
    }
    return ctx.reply('Bekor qilinadigan jarayon topilmadi.');
  });
};

const handleTopicSuggestionInput = async (ctx) => {
  const userId = ctx.from.id;
  if (!isAwaitingTopicSuggestion(userId)) return false;

  if (typeof ctx.message?.text !== 'string') {
    await ctx.reply('⚠️ Iltimos, mavzuni matn shaklida yuboring.');
    return true;
  }

  const text = ctx.message.text.trim();
  if (text.length < 10 || text.length > 200) {
    await ctx.reply(
      "⚠️ Mavzu uzunligi 10 dan 200 belgigacha bo'lishi kerak. Qaytadan kiriting yoki /cancel bosing."
    );
    return true;
  }

  clearTopicSuggestionState(userId);
  await models.createTopicSuggestion(userId, text);
  await ctx.reply(
    "✅ <b>Rahmat!</b> Taklifingiz qabul qilindi va ko'rib chiqish uchun saqlandi:\n\n" +
      `📌 <i>${moderation.escapeHtml(text)}</i>`,
    {
      parse_mode: 'HTML',
      reply_markup: getMainKeyboard().reply_markup
    }
  );
  return true;
};

module.exports = {
  registerStartHandlers,
  handleTopicSuggestionInput,
  isAwaitingTopicSuggestion,
  clearTopicSuggestionState,
  createDuelInvite,
  setBotUsername,
  getMainKeyboard
};
