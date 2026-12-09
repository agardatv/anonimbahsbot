'use strict';

var models = require('../database/models');
var matchmaker = require('../services/matchmaker');
var debateManager = require('../services/debateManager');
var moderation = require('../utils/moderation');
var startHandler = require('./start');

var TOPICS_PER_PAGE = 5;

function buildTopicsKeyboard(topics, page, queueCounts) {
  var totalPages = Math.max(1, Math.ceil(topics.length / TOPICS_PER_PAGE));
  var currentPage = Math.max(0, Math.min(page, totalPages - 1));
  var startIdx = currentPage * TOPICS_PER_PAGE;
  var slice = topics.slice(startIdx, startIdx + TOPICS_PER_PAGE);

  var rows = [
    [{ text: '⚡ Tezkor bahs (Tasodifiy mavzu)', callback_data: 'quick_match' }]
  ];

  for (var i = 0; i < slice.length; i++) {
    var topic = slice[i];
    var qInfo = queueCounts[String(topic.id)];
    var suffix = qInfo && qInfo.total > 0 ? ' (⏳ ' + qInfo.total + ')' : '';
    rows.push([
      {
        text: (startIdx + i + 1) + '. ' + topic.title + suffix,
        callback_data: 'topic_select_' + topic.id
      }
    ]);
  }

  if (totalPages > 1) {
    var navRow = [];
    if (currentPage > 0) {
      navRow.push({ text: '⬅️ Oldingi', callback_data: 'topics_page_' + (currentPage - 1) });
    }
    navRow.push({
      text: (currentPage + 1) + ' / ' + totalPages,
      callback_data: 'noop_page'
    });
    if (currentPage < totalPages - 1) {
      navRow.push({ text: 'Keyingi ➡️', callback_data: 'topics_page_' + (currentPage + 1) });
    }
    rows.push(navRow);
  }

  return {
    inline_keyboard: rows
  };
}

function showTopicList(ctx, page, editExisting) {
  var userId = ctx.from.id;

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

  return models.getActiveTopics().then(function (topics) {
    if (!topics || topics.length === 0) {
      return ctx.reply('⚠️ Hozircha faol bahs mavzulari mavjud emas.');
    }

    var queueCounts = matchmaker.getTopicQueueCounts();
    var qStats = matchmaker.getQueueStats();

    var text =
      '⚔️ <b>Bahs mavzusini tanlang:</b>\n' +
      '<i>(⏳ raqami — shu mavzuda kutayotganlar soni)</i>\n' +
      '👥 Hozir navbatda: <b>' + qStats.totalWaiting + '</b> | Faol bahsda: <b>' + qStats.activeDebaters + '</b>';

    var extra = {
      parse_mode: 'HTML',
      reply_markup: buildTopicsKeyboard(topics, page || 0, queueCounts)
    };

    if (editExisting && ctx.callbackQuery) {
      return ctx.editMessageText(text, extra).catch(function () {
        return ctx.reply(text, extra);
      });
    }
    return ctx.reply(text, extra);
  });
}

function handleQuickMatch(bot, ctx) {
  var userId = ctx.from.id;
  var chatId = ctx.chat.id;

  var result = matchmaker.findQuickMatch(userId, chatId);

  if (result.status === 'ALREADY_IN_DEBATE') {
    return ctx.answerCbQuery('Siz hozir faol bahsdasiz!', { show_alert: true });
  }

  if (result.status === 'ALREADY_IN_QUEUE') {
    return ctx.answerCbQuery('Siz allaqachon navbatdasiz!', { show_alert: true });
  }

  if (result.status === 'MATCHED') {
    return models.getTopicById(result.topicId).then(function (topic) {
      if (!topic) {
        return ctx.answerCbQuery('Mavzu topilmadi.', { show_alert: true });
      }
      return ctx.answerCbQuery('⚡ Tezkor raqib topildi!').then(function () {
        return ctx
          .editMessageText('⚡ Tezkor bahs: raqib topildi! Bahs boshlanmoqda...')
          .catch(function () {})
          .then(function () {
            return debateManager.startDebate(bot, result.userFor, result.userAgainst, topic);
          });
      });
    });
  }

  return models.getActiveTopics().then(function (topics) {
    if (!topics || topics.length === 0) {
      return ctx.answerCbQuery('Faol mavzular topilmadi.', { show_alert: true });
    }
    var randomTopic = topics[Math.floor(Math.random() * topics.length)];
    var randomStance = Math.random() < 0.5 ? 'FOR' : 'AGAINST';
    var waitMsgId =
      ctx.callbackQuery && ctx.callbackQuery.message
        ? ctx.callbackQuery.message.message_id
        : null;

    var qRes = matchmaker.joinOrMatch(userId, chatId, randomTopic.id, randomStance, waitMsgId);
    if (qRes.status === 'MATCHED') {
      return ctx.answerCbQuery('Raqib topildi!').then(function () {
        return debateManager.startDebate(bot, qRes.userFor, qRes.userAgainst, randomTopic);
      });
    }

    var stanceText =
      randomStance === 'FOR' ? '👍 Ha / Qo\'shilaman (FOR)' : '👎 Yo\'q / Qarshiman (AGAINST)';

    return ctx.answerCbQuery('Tasodifiy mavzu tanlandi').then(function () {
      return ctx
        .editMessageText(
          '⚡ <b>Tezkor bahs navbati</b>\n\n' +
            '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(randomTopic.title) + '\n' +
            '🎯 <b>Pozitsiyangiz:</b> ' + stanceText + '\n\n' +
            'Raqib qidirilmoqda... ⏳',
          {
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '❌ Bekor qilish', callback_data: 'cancel_queue' }]]
            }
          }
        )
        .catch(function () {});
    });
  });
}

function registerMatchmakingHandlers(bot) {
  bot.hears('⚔️ Bahsga qo\'shilish', function (ctx) {
    return models
      .registerOrGetUser(ctx.from.id, ctx.from.username, ctx.from.first_name)
      .then(function () {
        return showTopicList(ctx, 0, false);
      });
  });

  bot.action('debate_again', function (ctx) {
    return ctx.answerCbQuery().then(function () {
      return showTopicList(ctx, 0, false);
    });
  });

  bot.action('quick_match', function (ctx) {
    return handleQuickMatch(bot, ctx);
  });

  bot.action('noop_page', function (ctx) {
    return ctx.answerCbQuery();
  });

  bot.action(/^topics_page_(\d+)$/, function (ctx) {
    var page = Number(ctx.match[1]);
    return ctx.answerCbQuery().then(function () {
      return showTopicList(ctx, page, true);
    });
  });

  bot.action(/^topic_select_(\d+)$/, function (ctx) {
    var topicId = Number(ctx.match[1]);
    var userId = ctx.from.id;

    if (matchmaker.isUserInActiveDebate(userId)) {
      return ctx.answerCbQuery('Siz hozir faol bahsdasiz!', { show_alert: true });
    }
    if (matchmaker.isUserInQueue(userId)) {
      return ctx.answerCbQuery('Siz allaqachon navbatdasiz!', { show_alert: true });
    }

    return models.getTopicById(topicId).then(function (topic) {
      if (!topic || !topic.is_active) {
        return ctx.answerCbQuery('Bu mavzu topilmadi.', { show_alert: true });
      }

      var queueCounts = matchmaker.getTopicQueueCounts();
      var qInfo = queueCounts[String(topic.id)] || { FOR: 0, AGAINST: 0 };

      var forLabel = '👍 Ha / Qo\'shilaman (FOR)' + (qInfo.AGAINST > 0 ? ' ⚡ Raqib bor!' : '');
      var againstLabel = '👎 Yo\'q / Qarshiman (AGAINST)' + (qInfo.FOR > 0 ? ' ⚡ Raqib bor!' : '');

      return ctx.answerCbQuery().then(function () {
        var text =
          '📌 <b>Tanlangan mavzu:</b>\n' +
          '<i>' + moderation.escapeHtml(topic.title) + '</i>\n\n' +
          '🎯 <b>Pozitsiyangizni tanlang:</b>';

        return ctx.editMessageText(text, {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [{ text: forLabel, callback_data: 'stance_' + topic.id + '_FOR' }],
              [{ text: againstLabel, callback_data: 'stance_' + topic.id + '_AGAINST' }],
              [{ text: '🤝 Do\'st bilan duel (Havola olish)', callback_data: 'duel_create_' + topic.id }],
              [{ text: '⬅️ Mavzularga qaytish', callback_data: 'topics_page_0' }]
            ]
          }
        });
      });
    });
  });

  bot.action(/^duel_create_(\d+)$/, function (ctx) {
    var topicId = Number(ctx.match[1]);
    return ctx.answerCbQuery().then(function () {
      return startHandler.createDuelInvite(bot, ctx, topicId);
    });
  });

  bot.action(/^stance_(\d+)_(FOR|AGAINST)$/, function (ctx) {
    var topicId = Number(ctx.match[1]);
    var stance = ctx.match[2];
    var userId = ctx.from.id;
    var chatId = ctx.chat.id;

    return models.getTopicById(topicId).then(function (topic) {
      if (!topic || !topic.is_active) {
        return ctx.answerCbQuery('Mavzu topilmadi.', { show_alert: true });
      }

      var waitMsgId =
        ctx.callbackQuery && ctx.callbackQuery.message
          ? ctx.callbackQuery.message.message_id
          : null;

      var result = matchmaker.joinOrMatch(userId, chatId, topicId, stance, waitMsgId);

      if (result.status === 'ALREADY_IN_DEBATE') {
        return ctx.answerCbQuery('Siz hozir faol bahsdasiz!', { show_alert: true });
      }

      if (result.status === 'ALREADY_IN_QUEUE') {
        return ctx.answerCbQuery('Siz allaqachon navbatdasiz!', { show_alert: true });
      }

      if (result.status === 'QUEUED') {
        var stanceText =
          stance === 'FOR' ? '👍 Ha / Qo\'shilaman (FOR)' : '👎 Yo\'q / Qarshiman (AGAINST)';
        return ctx.answerCbQuery('Navbatga qo\'shildingiz!').then(function () {
          return ctx.editMessageText(
            '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(topic.title) + '\n' +
              '🎯 <b>Pozitsiyangiz:</b> ' + stanceText + '\n\n' +
              'Raqib qidirilmoqda... ⏳',
            {
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [[{ text: '❌ Bekor qilish', callback_data: 'cancel_queue' }]]
              }
            }
          );
        });
      }

      if (result.status === 'MATCHED') {
        return ctx.answerCbQuery('Raqib topildi!').then(function () {
          return debateManager.startDebate(bot, result.userFor, result.userAgainst, topic);
        });
      }
    });
  });

  bot.action('cancel_queue', function (ctx) {
    var removed = matchmaker.leaveQueue(ctx.from.id);
    if (!removed) {
      return ctx.answerCbQuery('Siz navbatda emassiz.', { show_alert: true }).then(function () {
        return ctx.editMessageText('ℹ️ Qidiruv allaqachon yakunlangan.').catch(function () {});
      });
    }

    return ctx.answerCbQuery('Bekor qilindi').then(function () {
      return ctx.editMessageText('❌ Raqib qidirish bekor qilindi.');
    });
  });
}

module.exports = {
  registerMatchmakingHandlers: registerMatchmakingHandlers
};
