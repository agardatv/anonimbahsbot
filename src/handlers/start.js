'use strict';

var crypto = require('crypto');
var Markup = require('telegraf').Markup;
var models = require('../database/models');
var matchmaker = require('../services/matchmaker');
var debateManager = require('../services/debateManager');
var moderation = require('../utils/moderation');

var awaitingTopicSuggestion = {};
var pendingDuels = {}; // { [duelId]: { creatorId, creatorChatId, topic, stance, createdAt } }
var cachedBotUsername = null;

function setBotUsername(username) {
  cachedBotUsername = username;
}

function getMainKeyboard() {
  return Markup.keyboard([
    ['⚔️ Bahsga qo\'shilish', '🏆 Reyting'],
    ['📊 Mening statistikam', '💡 Mavzu taklif qilish']
  ]).resize();
}

function createDuelInvite(bot, ctx, topicId) {
  var userId = ctx.from.id;
  if (matchmaker.isUserInActiveDebate(userId)) {
    return ctx.reply('⚠️ Siz hozir faol bahsdasiz!');
  }

  return models.getTopicById(topicId).then(function (topic) {
    if (!topic) {
      return ctx.reply('⚠️ Mavzu topilmadi.');
    }
    var duelId = crypto.randomBytes(6).toString('hex');
    var creatorStance = Math.random() < 0.5 ? 'FOR' : 'AGAINST';
    pendingDuels[duelId] = {
      creatorId: Number(userId),
      creatorChatId: Number(ctx.chat.id),
      topic: topic,
      stance: creatorStance,
      createdAt: Date.now()
    };

    var link = cachedBotUsername
      ? 'https://t.me/' + cachedBotUsername + '?start=duel_' + duelId
      : '/start duel_' + duelId;

    return ctx.reply(
      '🤝 <b>DO\'ST BILAN DUEL HAVOLASI</b>\n\n' +
        '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(topic.title) + '\n' +
        '🔗 Quyidagi havolani do\'stingizga yuboring. U bosishi bilan 1v1 bahs boshlanadi:\n\n' +
        '<code>' + moderation.escapeHtml(link) + '</code>',
      { parse_mode: 'HTML' }
    );
  });
}

function handleDuelJoin(bot, ctx, duelId) {
  var duel = pendingDuels[duelId];
  if (!duel) {
    return ctx.reply('⚠️ Bu duel havolasi eskirgan yoki allaqachon ishlatilgan.');
  }
  if (Number(ctx.from.id) === duel.creatorId) {
    return ctx.reply('⚠️ O\'zingiz bilan o\'zingiz duel o\'ynay olmaysiz! Havolani do\'stingizga yuboring.');
  }
  if (matchmaker.isUserInActiveDebate(ctx.from.id) || matchmaker.isUserInActiveDebate(duel.creatorId)) {
    return ctx.reply('⚠️ Ishtirokchilardan biri hozir boshqa faol bahsda.');
  }

  delete pendingDuels[duelId];

  var creatorEntry = {
    userId: duel.creatorId,
    chatId: duel.creatorChatId,
    topicId: duel.topic.id,
    stance: duel.stance
  };
  var friendEntry = {
    userId: Number(ctx.from.id),
    chatId: Number(ctx.chat.id),
    topicId: duel.topic.id,
    stance: duel.stance === 'FOR' ? 'AGAINST' : 'FOR'
  };

  var userFor = duel.stance === 'FOR' ? creatorEntry : friendEntry;
  var userAgainst = duel.stance === 'AGAINST' ? creatorEntry : friendEntry;

  return debateManager.startDebate(bot, userFor, userAgainst, duel.topic);
}

function sendWelcome(ctx) {
  var user = ctx.from;
  return models
    .registerOrGetUser(user.id, user.username, user.first_name)
    .then(function () {
      var name = moderation.escapeHtml(user.first_name || 'Bahschi');
      var welcomeText =
        '🎙 <b>Anonim Bahs Arenasiga xush kelibsiz, ' + name + '!</b>\n\n' +
        'Bu yerda siz tasodifiy raqib yoki do\'stingiz bilan <b>jonli bahs</b> olib borasiz, guruhlarda esa <b>Mini App + jamoaviy Voice Chat</b> da bellashasiz.\n' +
        'Bahs yakunida <b>AI Hakam</b> g\'olibni e\'lon qiladi va ELO reyting beradi.\n\n' +
        '👇 Quyidagi menyudan kerakli bo\'limni tanlang:';

      return ctx.reply(welcomeText, {
        parse_mode: 'HTML',
        reply_markup: getMainKeyboard().reply_markup
      });
    });
}

function isAwaitingTopicSuggestion(userId) {
  return Boolean(awaitingTopicSuggestion[String(userId)]);
}

function clearTopicSuggestionState(userId) {
  delete awaitingTopicSuggestion[String(userId)];
}

function registerStartHandlers(bot) {
  bot.start(function (ctx) {
    clearTopicSuggestionState(ctx.from.id);
    var payload = ctx.startPayload || '';
    if (payload.indexOf('duel_') === 0) {
      var duelId = payload.slice(5);
      return models
        .registerOrGetUser(ctx.from.id, ctx.from.username, ctx.from.first_name)
        .then(function () {
          return handleDuelJoin(bot, ctx, duelId);
        });
    }
    return sendWelcome(ctx);
  });

  bot.command('menu', function (ctx) {
    clearTopicSuggestionState(ctx.from.id);
    return sendWelcome(ctx);
  });

  bot.hears('💡 Mavzu taklif qilish', function (ctx) {
    if (matchmaker.isUserInActiveDebate(ctx.from.id)) {
      return ctx.reply('⚠️ Siz hozir faol bahsdasiz! Avval bahsni yakunlang.');
    }
    if (matchmaker.isUserInQueue(ctx.from.id)) {
      return ctx.reply('⏳ Siz hozir raqib kutmoqdasiz. Avval navbatni bekor qiling.');
    }

    awaitingTopicSuggestion[String(ctx.from.id)] = true;
    return ctx.reply(
      '💡 <b>Yangi bahs mavzusini taklif qiling!</b>\n\n' +
        'Mavzuni savol ko\'rinishida yuboring (masalan: <i>"Kitob o\'qish yaxshimi yoki kino ko\'rish?"</i>).\n' +
        'Bekor qilish uchun /cancel buyrug\'ini bosing.',
      { parse_mode: 'HTML' }
    );
  });

  bot.command('cancel', function (ctx) {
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
}

function handleTopicSuggestionInput(ctx) {
  var userId = ctx.from.id;
  if (!isAwaitingTopicSuggestion(userId)) {
    return Promise.resolve(false);
  }

  if (!ctx.message || typeof ctx.message.text !== 'string') {
    return ctx.reply('⚠️ Iltimos, mavzuni matn shaklida yuboring.').then(function () {
      return true;
    });
  }

  var text = ctx.message.text.trim();
  if (text.length < 10 || text.length > 200) {
    return ctx
      .reply('⚠️ Mavzu uzunligi 10 dan 200 belgigacha bo\'lishi kerak. Qaytadan kiriting yoki /cancel bosing.')
      .then(function () {
        return true;
      });
  }

  clearTopicSuggestionState(userId);
  return models
    .createTopicSuggestion(userId, text)
    .then(function () {
      return ctx.reply(
        '✅ <b>Rahmat!</b> Taklifingiz qabul qilindi va ko\'rib chiqish uchun saqlandi:\n\n' +
          '📌 <i>' + moderation.escapeHtml(text) + '</i>',
        {
          parse_mode: 'HTML',
          reply_markup: getMainKeyboard().reply_markup
        }
      );
    })
    .then(function () {
      return true;
    });
}

module.exports = {
  registerStartHandlers: registerStartHandlers,
  handleTopicSuggestionInput: handleTopicSuggestionInput,
  isAwaitingTopicSuggestion: isAwaitingTopicSuggestion,
  clearTopicSuggestionState: clearTopicSuggestionState,
  createDuelInvite: createDuelInvite,
  setBotUsername: setBotUsername,
  getMainKeyboard: getMainKeyboard
};
