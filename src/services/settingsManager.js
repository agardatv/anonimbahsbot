'use strict';

const db = require('../database/db');
const config = require('../config');

const state = {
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

const loadSettings = async () => {
  const rows = await db
    .getCollection('settings')
    .find({}, { projection: { _id: 0, key: 1, value: 1 } })
    .toArray();

  for (const { key: k, value: v } of rows) {
    if (k === 'maintenance_mode') state.maintenanceMode = v === '1';
    if (k === 'debate_duration_sec' && !Number.isNaN(Number(v))) state.debateDurationSec = Number(v);
    if (k === 'elo_win' && !Number.isNaN(Number(v))) state.eloWin = Number(v);
    if (k === 'elo_loss' && !Number.isNaN(Number(v))) state.eloLoss = Number(v);
    if (k === 'elo_draw' && !Number.isNaN(Number(v))) state.eloDraw = Number(v);
    if (k === 'min_team_size' && !Number.isNaN(Number(v))) state.minTeamSize = Number(v);
    if (k === 'max_team_size' && !Number.isNaN(Number(v))) state.maxTeamSize = Number(v);
    if (k === 'ai_provider' && v) state.aiProvider = v;
    if (k === 'ai_model') state.aiModel = v;
    if (k === 'extra_admin_ids') {
      state.extraAdminIds = v
        ? v
            .split(',')
            .map((x) => Number(x.trim()))
            .filter((n) => !Number.isNaN(n) && n > 0)
        : [];
    }
  }
  return state;
};

const saveSetting = (key, value) =>
  db.getCollection('settings').updateOne(
    { key },
    { $set: { key, value: String(value) } },
    { upsert: true }
  );

const getSettings = () => state;

const isAdmin = (userId) => {
  const uid = Number(userId);
  return config.ADMIN_IDS.includes(uid) || state.extraAdminIds.includes(uid);
};

const getAllAdminIds = () => [...new Set([...config.ADMIN_IDS, ...state.extraAdminIds])];

const addAdmin = async (userId) => {
  const uid = Number(userId);
  if (Number.isNaN(uid) || uid <= 0) return false;
  if (!state.extraAdminIds.includes(uid) && !config.ADMIN_IDS.includes(uid)) {
    state.extraAdminIds.push(uid);
  }
  await saveSetting('extra_admin_ids', state.extraAdminIds.join(','));
  return true;
};

const removeAdmin = async (userId) => {
  const uid = Number(userId);
  state.extraAdminIds = state.extraAdminIds.filter((id) => id !== uid);
  await saveSetting('extra_admin_ids', state.extraAdminIds.join(','));
  return true;
};

const toggleMaintenanceMode = async () => {
  state.maintenanceMode = !state.maintenanceMode;
  await saveSetting('maintenance_mode', state.maintenanceMode ? '1' : '0');
  return state.maintenanceMode;
};

const setDebateDurationSec = async (sec) => {
  const s = Math.max(30, Math.min(1800, Math.round(Number(sec) || 180)));
  state.debateDurationSec = s;
  await saveSetting('debate_duration_sec', s);
  return s;
};

const setEloRewards = async (win, loss, draw) => {
  const w = Math.round(Number(win));
  const l = Math.round(Number(loss));
  const d = Math.round(Number(draw));
  if (![w, l, d].every(Number.isFinite)) {
    throw new Error("ELO qiymatlari son bo'lishi kerak");
  }
  state.eloWin = w;
  state.eloLoss = l;
  state.eloDraw = d;
  await Promise.all([
    saveSetting('elo_win', state.eloWin),
    saveSetting('elo_loss', state.eloLoss),
    saveSetting('elo_draw', state.eloDraw)
  ]);
  return state;
};

const setTeamLimits = async (minSize, maxSize) => {
  if (!Number.isFinite(Number(minSize)) || !Number.isFinite(Number(maxSize))) {
    throw new Error("Jamoa limitlari son bo'lishi kerak");
  }
  const minV = Math.max(1, Math.min(10, Math.round(Number(minSize))));
  const maxV = Math.max(minV, Math.min(15, Math.round(Number(maxSize))));
  state.minTeamSize = minV;
  state.maxTeamSize = maxV;
  await Promise.all([
    saveSetting('min_team_size', minV),
    saveSetting('max_team_size', maxV)
  ]);
  return state;
};

module.exports = {
  loadSettings,
  saveSetting,
  getSettings,
  isAdmin,
  getAllAdminIds,
  addAdmin,
  removeAdmin,
  toggleMaintenanceMode,
  setDebateDurationSec,
  setEloRewards,
  setTeamLimits
};
