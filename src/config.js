'use strict';

require('dotenv').config();

function getEnv(name, fallback) {
  var val = process.env[name];
  if (val !== undefined && val !== '') {
    return val;
  }
  return fallback;
}

function parseAdminIds(raw) {
  if (!raw) {
    return [];
  }
  var parts = String(raw).split(',');
  var ids = [];
  for (var i = 0; i < parts.length; i++) {
    var num = Number(parts[i].trim());
    if (!isNaN(num) && num > 0) {
      ids.push(num);
    }
  }
  return ids;
}

var webAppUrl = getEnv('WEBAPP_URL', 'http://localhost:3000').replace(/\/+$/, '');
var devModeEnv = getEnv('DEV_MODE', '').toLowerCase();
var isLocalhost =
  webAppUrl.indexOf('http://localhost') === 0 || webAppUrl.indexOf('http://127.0.0.1') === 0;

module.exports = {
  BOT_TOKEN: getEnv('BOT_TOKEN', ''),
  ADMIN_IDS: parseAdminIds(getEnv('ADMIN_IDS', '')),
  AI_PROVIDER: getEnv('AI_PROVIDER', 'gemini').toLowerCase(),
  AI_API_KEY: getEnv('AI_API_KEY', ''),
  AI_MODEL: getEnv('AI_MODEL', ''),
  HIGHLIGHT_CHANNEL_ID: getEnv('HIGHLIGHT_CHANNEL_ID', ''),
  WEBAPP_PORT: Number(getEnv('WEBAPP_PORT', '3000')) || 3000,
  WEBAPP_URL: webAppUrl,
  IS_HTTPS_WEBAPP: webAppUrl.indexOf('https://') === 0,
  DEV_MODE: devModeEnv === 'true' || (devModeEnv === '' && isLocalhost),
  DATABASE_URL: getEnv('DATABASE_URL', './data/debate.db'),

  // Optional TURN Server for WebRTC
  TURN_URL: getEnv('TURN_URL', ''),
  TURN_USERNAME: getEnv('TURN_USERNAME', ''),
  TURN_CREDENTIAL: getEnv('TURN_CREDENTIAL', ''),

  // Default Debate rules & timing
  DEBATE_DURATION_MS: 180 * 1000,
  WARNING_60S_MS: 120 * 1000,
  WARNING_15S_MS: 165 * 1000,

  // Group Team Debate limits
  MIN_TEAM_SIZE: 3,
  MAX_TEAM_SIZE: 7,

  // Rate limiting & message constraints
  RATE_LIMIT_MS: 2000,
  MAX_MESSAGE_LENGTH: 500,

  // ELO & Ranking
  STARTING_ELO: 1000,
  ELO_WIN: 25,
  ELO_LOSS: -15,
  ELO_DRAW: 5,
  DAILY_QUEST_TARGET: 3,
  DAILY_QUEST_BONUS_ELO: 15,

  HIGHLIGHT_MIN_TOTAL_SCORE: 16
};
