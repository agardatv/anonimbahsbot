'use strict';

var matchmaker = require('../services/matchmaker');
var debateManager = require('../services/debateManager');
var startHandler = require('./start');
var adminHandler = require('./admin');

function registerDebateChatHandlers(bot) {
  bot.action(/^surrender_([a-f0-9]+)$/, function (ctx) {
    var sessionId = ctx.match[1];
    var userId = ctx.from.id;

    return debateManager.handleSurrender(bot, userId, sessionId).then(function (handled) {
      if (!handled) {
        return ctx.answerCbQuery('Bu bahs allaqachon yakunlangan.', { show_alert: true });
      }
      return ctx.answerCbQuery('Siz bahsda taslim bo\'ldingiz.');
    });
  });

  bot.action(/^report_([a-f0-9]+)$/, function (ctx) {
    var sessionId = ctx.match[1];
    var userId = ctx.from.id;

    return debateManager.handleReport(bot, userId, sessionId).then(function (res) {
      if (!res.ok) {
        if (res.reason === 'DUPLICATE') {
          return ctx.answerCbQuery('Siz bu bahs bo\'yicha allaqachon shikoyat yuborgansiz.', {
            show_alert: true
          });
        }
        return ctx.answerCbQuery('Shikoyat yuborib bo\'lmadi.', { show_alert: true });
      }
      return ctx.answerCbQuery('✅ Shikoyatingiz adminga yuborildi!', { show_alert: true });
    });
  });

  bot.on('message', function (ctx, next) {
    var userId = ctx.from && ctx.from.id;
    if (!userId) {
      return next();
    }

    if (matchmaker.isUserInActiveDebate(userId)) {
      return debateManager.handleRelayMessage(bot, ctx).then(function (handled) {
        if (!handled) {
          return next();
        }
      });
    }

    if (adminHandler.isAwaitingBroadcast(userId)) {
      return adminHandler.handleBroadcastInput(bot, ctx).then(function (handled) {
        if (!handled) {
          return next();
        }
      });
    }

    if (adminHandler.isAwaitingNewTopic(userId)) {
      return adminHandler.handleNewTopicInput(ctx).then(function (handled) {
        if (!handled) {
          return next();
        }
      });
    }

    if (adminHandler.isAwaitingTopicEdit(userId)) {
      return adminHandler.handleTopicEditInput(ctx).then(function (handled) {
        if (!handled) {
          return next();
        }
      });
    }

    if (startHandler.isAwaitingTopicSuggestion(userId)) {
      return startHandler.handleTopicSuggestionInput(ctx).then(function (handled) {
        if (!handled) {
          return next();
        }
      });
    }

    if (matchmaker.isUserInQueue(userId)) {
      return ctx.reply(
        '⏳ Siz hozir raqib qidirish navbatidasiz. Iltimos kuting yoki "❌ Bekor qilish" tugmasini bosing.'
      );
    }

    return next();
  });
}

module.exports = {
  registerDebateChatHandlers: registerDebateChatHandlers
};
