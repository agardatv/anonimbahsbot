'use strict';

const { Telegraf } = require('telegraf');
const config = require('./config');
const db = require('./database/db');
const models = require('./database/models');
const seed = require('./database/seed');
const settingsManager = require('./services/settingsManager');
const matchmaker = require('./services/matchmaker');
const timerManager = require('./services/timerManager');
const debateManager = require('./services/debateManager');
const webappServer = require('./webapp/server');
const logger = require('./utils/logger');

const startHandler = require('./handlers/start');
const matchmakingHandler = require('./handlers/matchmaking');
const statsHandler = require('./handlers/stats');
const adminHandler = require('./handlers/admin');
const groupDebateHandler = require('./handlers/groupDebate');
const debateChatHandler = require('./handlers/debateChat');

if (!config.BOT_TOKEN) {
  logger.error("XATOLIK: .env faylida BOT_TOKEN ko'rsatilmagan!");
  process.exit(1);
}

process.on('unhandledRejection', (reason) => {
  logger.error(`Unhandled rejection: ${reason?.stack || reason}`);
});

const bot = new Telegraf(config.BOT_TOKEN);
let webServerInstance = null;

bot.catch((err, ctx) => {
  logger.error(`Telegraf xatoligi (${ctx?.updateType}): ${err?.message ?? err}`);
});

// Middleware: allow private, group, and supergroup chats
bot.use((ctx, next) => {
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
bot.use(async (ctx, next) => {
  if (!ctx.from) return next();
  const banInfo = await models.isUserBanned(ctx.from.id);
  if (banInfo.banned) {
    if (ctx.callbackQuery) {
      return ctx.answerCbQuery('🚫 Siz bloklangansiz.', { show_alert: true });
    }
    if (ctx.chat?.type === 'private') {
      return ctx.reply('🚫 Siz qoidalarni buzganingiz uchun botdan foydalanishdan bloklangansiz.');
    }
    return;
  }
  return next();
});

// Middleware: Maintenance Mode (allows Super-Admins, blocks others)
bot.use((ctx, next) => {
  const s = settingsManager.getSettings();
  if (s.maintenanceMode && ctx.from && !settingsManager.isAdmin(ctx.from.id)) {
    if (ctx.callbackQuery) {
      return ctx.answerCbQuery('⚙️ Botda texnik ishlar olib borilmoqda.', { show_alert: true });
    }
    if (ctx.chat?.type === 'private') {
      return ctx.reply('⚙️ Botda texnik ishlar olib borilmoqda. Tez orada qaytamiz!');
    }
    return;
  }
  return next();
});

// Middleware: route incoming private messages during an active 1v1 debate directly to debateManager
bot.use((ctx, next) => {
  if (
    ctx.chat?.type === 'private' &&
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
bot.use((ctx, next) => {
  if (ctx.chat && ctx.chat.type !== 'private') return;
  return next();
});

startHandler.registerStartHandlers(bot);
adminHandler.registerAdminHandlers(bot);
matchmakingHandler.registerMatchmakingHandlers(bot);
statsHandler.registerStatsHandlers(bot);
debateChatHandler.registerDebateChatHandlers(bot);

const shutdown = async (signal) => {
  logger.info(`${signal} qabul qilindi. Bot xavfsiz to'xtatilmoqda...`);
  timerManager.clearAllTimers();
  bot.stop(signal);
  webServerInstance?.server?.close();
  try {
    await db.closeDatabase();
    process.exit(0);
  } catch {
    process.exit(1);
  }
};

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

// Initialize DB -> Load Settings -> Seed topics -> Close orphaned sessions -> Start Mini App -> Launch bot
(async () => {
  try {
    await db.initDatabase();
    await settingsManager.loadSettings();

    const seedRes = await seed.seedTopics(false);
    if (!seedRes.skipped) {
      logger.info(`Boshlang'ich mavzular yuklandi: ${seedRes.inserted}`);
    }

    const cleanedCount = await debateManager.cleanupOrphanedSessions(bot);
    if (cleanedCount > 0) {
      logger.info(`Oldingi uzilgan faol sessiyalar yopildi: ${cleanedCount}`);
    }

    webServerInstance = await webappServer.startWebAppServer();
    const botInfo = await bot.telegram.getMe();
    if (botInfo?.username) {
      groupDebateHandler.setBotUsername(botInfo.username);
      startHandler.setBotUsername(botInfo.username);
    }

    await bot.launch();
    logger.info(`Anonim Bahs Arenasi boti va Mini App serveri ishga tushdi! (Node ${process.version})`);
  } catch (err) {
    logger.error(`Botni ishga tushirishda xatolik: ${err?.message ?? err}`);
    process.exit(1);
  }
})();
