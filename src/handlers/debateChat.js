'use strict';

const matchmaker = require('../services/matchmaker');
const debateManager = require('../services/debateManager');
const startHandler = require('./start');
const adminHandler = require('./admin');

const registerDebateChatHandlers = (bot) => {
  bot.action(/^surrender_([a-f0-9]+)$/, async (ctx) => {
    const sessionId = ctx.match[1];
    const handled = await debateManager.handleSurrender(bot, ctx.from.id, sessionId);
    if (!handled) {
      return ctx.answerCbQuery('Bu bahs allaqachon yakunlangan.', { show_alert: true });
    }
    return ctx.answerCbQuery("Siz bahsda taslim bo'ldingiz.");
  });

  bot.action(/^report_([a-f0-9]+)$/, async (ctx) => {
    const sessionId = ctx.match[1];
    const res = await debateManager.handleReport(bot, ctx.from.id, sessionId);
    if (!res.ok) {
      if (res.reason === 'DUPLICATE') {
        return ctx.answerCbQuery("Siz bu bahs bo'yicha allaqachon shikoyat yuborgansiz.", {
          show_alert: true
        });
      }
      return ctx.answerCbQuery("Shikoyat yuborib bo'lmadi.", { show_alert: true });
    }
    return ctx.answerCbQuery('✅ Shikoyatingiz adminga yuborildi!', { show_alert: true });
  });

  bot.on('message', async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId) return next();

    if (matchmaker.isUserInActiveDebate(userId)) {
      const handled = await debateManager.handleRelayMessage(bot, ctx);
      if (!handled) return next();
      return;
    }

    if (adminHandler.isAwaitingBroadcast(userId)) {
      const handled = await adminHandler.handleBroadcastInput(bot, ctx);
      if (!handled) return next();
      return;
    }

    if (adminHandler.isAwaitingNewTopic(userId)) {
      const handled = await adminHandler.handleNewTopicInput(ctx);
      if (!handled) return next();
      return;
    }

    if (adminHandler.isAwaitingTopicEdit(userId)) {
      const handled = await adminHandler.handleTopicEditInput(ctx);
      if (!handled) return next();
      return;
    }

    if (startHandler.isAwaitingTopicSuggestion(userId)) {
      const handled = await startHandler.handleTopicSuggestionInput(ctx);
      if (!handled) return next();
      return;
    }

    if (matchmaker.isUserInQueue(userId)) {
      return ctx.reply(
        '⏳ Siz hozir raqib qidirish navbatidasiz. Iltimos kuting yoki "❌ Bekor qilish" tugmasini bosing.'
      );
    }

    return next();
  });
};

module.exports = {
  registerDebateChatHandlers
};
