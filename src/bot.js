'use strict';

var Telegraf = require('telegraf').Telegraf;
var config = require('./config');
var db = require('./database/db');
var models = require('./database/models');
var seed = require('./database/seed');
var settingsManager = require('./services/settingsManager');
var matchmaker = require('./services/matchmaker');
var timerManager = require('./services/timerManager');
var debateManager = require('./services/debateManager');
var webappServer = require('./webapp/server');
var logger = require('./utils/logger');

var startHandler = require('./handlers/start');
var matchmakingHandler = require('./handlers/matchmaking');
var statsHandler = require('./handlers/stats');
var adminHandler = require('./handlers/admin');
var groupDebateHandler = require('./handlers/groupDebate');
var debateChatHandler = require('./handlers/debateChat');

if (!config.BOT_TOKEN) {
  logger.error('XATOLIK: .env faylida BOT_TOKEN ko\'rsatilmagan!');
  process.exit(1);
}

var bot = new Telegraf(config.BOT_TOKEN);
var webServerInstance = null;

bot.catch(function (err, ctx) {
  logger.error('Telegraf xatoligi (' + (ctx && ctx.updateType) + '):', err && err.message ? err.message : err);
});

// Middleware: allow private, group, and supergroup chats
bot.use(function (ctx, next) {
  if (
    ctx.chat &&
    ctx.chat.type !== 'private' &&
    ctx.chat.type !== 'group' &&
    ctx.chat.type !== 'supergroup'
  ) {
    return;
  }
  return next();
});

// Middleware: block banned users
bot.use(function (ctx, next) {
  if (!ctx.from) {
    return next();
  }
  return models.isUserBanned(ctx.from.id).then(function (banInfo) {
    if (banInfo.banned) {
      if (ctx.callbackQuery) {
        return ctx.answerCbQuery('🚫 Siz bloklangansiz.', { show_alert: true });
      }
      if (ctx.chat && ctx.chat.type === 'private') {
        return ctx.reply('🚫 Siz qoidalarni buzganingiz uchun botdan foydalanishdan bloklangansiz.');
      }
      return;
    }
    return next();
  });
});

// Middleware: Maintenance Mode (allows Super-Admins, blocks others)
bot.use(function (ctx, next) {
  var s = settingsManager.getSettings();
  if (s.maintenanceMode && ctx.from && !settingsManager.isAdmin(ctx.from.id)) {
    if (ctx.callbackQuery) {
      return ctx.answerCbQuery('⚙️ Botda texnik ishlar olib borilmoqda.', { show_alert: true });
    }
    if (ctx.chat && ctx.chat.type === 'private') {
      return ctx.reply('⚙️ Botda texnik ishlar olib borilmoqda. Tez orada qaytamiz!');
    }
    return;
  }
  return next();
});

// Middleware: route incoming private messages during an active 1v1 debate directly to debateManager
bot.use(function (ctx, next) {
  if (
    ctx.chat &&
    ctx.chat.type === 'private' &&
    ctx.updateType === 'message' &&
    ctx.from &&
    matchmaker.isUserInActiveDebate(ctx.from.id)
  ) {
    return debateManager.handleRelayMessage(bot, ctx);
  }
  return next();
});

// Register group handlers
groupDebateHandler.registerGroupHandlers(bot);

// Register private-chat handlers
bot.use(function (ctx, next) {
  if (ctx.chat && ctx.chat.type !== 'private') {
    return;
  }
  return next();
});

startHandler.registerStartHandlers(bot);
adminHandler.registerAdminHandlers(bot);
matchmakingHandler.registerMatchmakingHandlers(bot);
statsHandler.registerStatsHandlers(bot);
debateChatHandler.registerDebateChatHandlers(bot);

function shutdown(signal) {
  logger.info(signal + ' qabul qilindi. Bot xavfsiz to\'xtatilmoqda...');
  timerManager.clearAllTimers();
  bot.stop(signal);
  if (webServerInstance && webServerInstance.server) {
    webServerInstance.server.close();
  }
  db.closeDatabase()
    .then(function () {
      process.exit(0);
    })
    .catch(function () {
      process.exit(1);
    });
}

process.once('SIGINT', function () {
  shutdown('SIGINT');
});
process.once('SIGTERM', function () {
  shutdown('SIGTERM');
});

// Initialize DB -> Load Settings -> Seed 15 topics -> Close orphaned sessions -> Start Mini App -> Launch bot
db.initDatabase()
  .then(function () {
    return settingsManager.loadSettings();
  })
  .then(function () {
    return seed.seedTopics(false);
  })
  .then(function (seedRes) {
    if (!seedRes.skipped) {
      logger.info('Boshlang\'ich mavzular yuklandi: ' + seedRes.inserted);
    }
    return debateManager.cleanupOrphanedSessions(bot);
  })
  .then(function (cleanedCount) {
    if (cleanedCount > 0) {
      logger.info('Oldingi uzilgan faol sessiyalar yopildi: ' + cleanedCount);
    }
    return webappServer.startWebAppServer();
  })
  .then(function (srv) {
    webServerInstance = srv;
    return bot.telegram.getMe();
  })
  .then(function (botInfo) {
    if (botInfo && botInfo.username) {
      groupDebateHandler.setBotUsername(botInfo.username);
      startHandler.setBotUsername(botInfo.username);
    }
    return bot.launch();
  })
  .then(function () {
    logger.info('Anonim Bahs Arenasi boti va Mini App serveri muvaffaqiyatli ishga tushdi!');
  })
  .catch(function (err) {
    logger.error('Botni ishga tushirishda xatolik:', err && err.message ? err.message : err);
    process.exit(1);
  });
