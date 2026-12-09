'use strict';

var db = require('../database/db');
var config = require('../config');

var state = {
  maintenanceMode: false,
  debateDurationSec: Math.round(config.DEBATE_DURATION_MS / 1000),
  eloWin: config.ELO_WIN,
  eloLoss: config.ELO_LOSS,
  eloDraw: config.ELO_DRAW,
  minTeamSize: config.MIN_TEAM_SIZE,
  maxTeamSize: config.MAX_TEAM_SIZE,
  aiProvider: config.AI_PROVIDER,
  aiModel: config.AI_MODEL,
  extraAdminIds: []
};

function loadSettings() {
  return db.all('SELECT key, value FROM settings').then(function (rows) {
    for (var i = 0; i < rows.length; i++) {
      var k = rows[i].key;
      var v = rows[i].value;
      if (k === 'maintenance_mode') state.maintenanceMode = v === '1';
      if (k === 'debate_duration_sec' && !isNaN(Number(v))) state.debateDurationSec = Number(v);
      if (k === 'elo_win' && !isNaN(Number(v))) state.eloWin = Number(v);
      if (k === 'elo_loss' && !isNaN(Number(v))) state.eloLoss = Number(v);
      if (k === 'elo_draw' && !isNaN(Number(v))) state.eloDraw = Number(v);
      if (k === 'min_team_size' && !isNaN(Number(v))) state.minTeamSize = Number(v);
      if (k === 'max_team_size' && !isNaN(Number(v))) state.maxTeamSize = Number(v);
      if (k === 'ai_provider' && v) state.aiProvider = v;
      if (k === 'ai_model') state.aiModel = v;
      if (k === 'extra_admin_ids') {
        state.extraAdminIds = v
          ? v
              .split(',')
              .map(function (x) {
                return Number(x.trim());
              })
              .filter(function (n) {
                return !isNaN(n) && n > 0;
              })
          : [];
      }
    }
    return state;
  });
}

function saveSetting(key, value) {
  return db.run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, String(value)]
  );
}

function getSettings() {
  return state;
}

function isAdmin(userId) {
  var uid = Number(userId);
  if (config.ADMIN_IDS.indexOf(uid) !== -1) {
    return true;
  }
  return state.extraAdminIds.indexOf(uid) !== -1;
}

function getAllAdminIds() {
  var map = {};
  var list = [];
  var combined = config.ADMIN_IDS.concat(state.extraAdminIds);
  for (var i = 0; i < combined.length; i++) {
    if (!map[combined[i]]) {
      map[combined[i]] = true;
      list.push(combined[i]);
    }
  }
  return list;
}

function addAdmin(userId) {
  var uid = Number(userId);
  if (isNaN(uid) || uid <= 0) return Promise.resolve(false);
  if (state.extraAdminIds.indexOf(uid) === -1 && config.ADMIN_IDS.indexOf(uid) === -1) {
    state.extraAdminIds.push(uid);
  }
  return saveSetting('extra_admin_ids', state.extraAdminIds.join(',')).then(function () {
    return true;
  });
}

function removeAdmin(userId) {
  var uid = Number(userId);
  state.extraAdminIds = state.extraAdminIds.filter(function (id) {
    return id !== uid;
  });
  return saveSetting('extra_admin_ids', state.extraAdminIds.join(',')).then(function () {
    return true;
  });
}

function toggleMaintenanceMode() {
  state.maintenanceMode = !state.maintenanceMode;
  return saveSetting('maintenance_mode', state.maintenanceMode ? '1' : '0').then(function () {
    return state.maintenanceMode;
  });
}

function setDebateDurationSec(sec) {
  var s = Math.max(30, Math.min(1800, Math.round(Number(sec) || 180)));
  state.debateDurationSec = s;
  return saveSetting('debate_duration_sec', s).then(function () {
    return s;
  });
}

function setEloRewards(win, loss, draw) {
  state.eloWin = Math.round(Number(win));
  state.eloLoss = Math.round(Number(loss));
  state.eloDraw = Math.round(Number(draw));
  return Promise.all([
    saveSetting('elo_win', state.eloWin),
    saveSetting('elo_loss', state.eloLoss),
    saveSetting('elo_draw', state.eloDraw)
  ]).then(function () {
    return state;
  });
}

function setTeamLimits(minSize, maxSize) {
  var minV = Math.max(1, Math.min(10, Math.round(Number(minSize))));
  var maxV = Math.max(minV, Math.min(15, Math.round(Number(maxSize))));
  state.minTeamSize = minV;
  state.maxTeamSize = maxV;
  return Promise.all([
    saveSetting('min_team_size', minV),
    saveSetting('max_team_size', maxV)
  ]).then(function () {
    return state;
  });
}

module.exports = {
  loadSettings: loadSettings,
  saveSetting: saveSetting,
  getSettings: getSettings,
  isAdmin: isAdmin,
  getAllAdminIds: getAllAdminIds,
  addAdmin: addAdmin,
  removeAdmin: removeAdmin,
  toggleMaintenanceMode: toggleMaintenanceMode,
  setDebateDurationSec: setDebateDurationSec,
  setEloRewards: setEloRewards,
  setTeamLimits: setTeamLimits
};
