'use strict';

const crypto = require('crypto');
const config = require('../config');
const models = require('../database/models');
const aiJudge = require('./aiJudge');
const timerManager = require('./timerManager');
const settingsManager = require('./settingsManager');
const moderation = require('../utils/moderation');
const logger = require('../utils/logger');

const lobbies = new Map();
const activeMatches = new Map();

const LOBBY_EXPIRY_MS = 15 * 60 * 1000;
const FINISHED_MATCH_TTL_MS = 30 * 60 * 1000;
let wsBroadcaster = null;

const setWsBroadcaster = (fn) => {
  wsBroadcaster = fn;
};

const emitMatchEvent = (matchId, eventName, payload) => {
  wsBroadcaster?.(matchId, eventName, payload);
};

const generateId = () => crypto.randomBytes(8).toString('hex');

const cleanupExpiredLobbies = () => {
  const now = Date.now();
  for (const [id, lobby] of lobbies.entries()) {
    if (now - lobby.createdAt > LOBBY_EXPIRY_MS) {
      lobbies.delete(id);
    }
  }
};

const hasActiveLobbyInChat = (chatId) => {
  cleanupExpiredLobbies();
  const targetChatId = Number(chatId);
  for (const lobby of lobbies.values()) {
    if (lobby.chatId === targetChatId) return lobby;
  }
  return null;
};

const createLobby = (chatId, creatorId, topic) => {
  cleanupExpiredLobbies();
  const lobbyId = generateId();
  const lobby = {
    lobbyId,
    chatId: Number(chatId),
    creatorId: Number(creatorId),
    topic,
    messageId: null,
    forPlayers: [],
    againstPlayers: [],
    createdAt: Date.now()
  };
  lobbies.set(lobbyId, lobby);
  return lobby;
};

const getLobby = (lobbyId) => {
  cleanupExpiredLobbies();
  return lobbies.get(lobbyId) ?? null;
};

const deleteLobby = (lobbyId) => lobbies.delete(lobbyId);

const removePlayerFromArray = (arr, userId) => {
  const idx = arr.findIndex((p) => Number(p.id) === Number(userId));
  if (idx === -1) return false;
  arr.splice(idx, 1);
  return true;
};

const findPlayerInArray = (arr, userId) =>
  arr.find((p) => Number(p.id) === Number(userId)) ?? null;

const joinLobbyTeam = (lobbyId, user, team) => {
  cleanupExpiredLobbies();
  const lobby = lobbies.get(lobbyId);
  if (!lobby) return { ok: false, reason: 'LOBBY_NOT_FOUND' };

  const maxTeam = settingsManager.getSettings().maxTeamSize;
  const targetArr = team === 'FOR' ? lobby.forPlayers : lobby.againstPlayers;
  const otherArr = team === 'FOR' ? lobby.againstPlayers : lobby.forPlayers;

  if (findPlayerInArray(targetArr, user.id)) {
    removePlayerFromArray(targetArr, user.id);
    return { ok: true, action: 'LEFT', lobby };
  }

  if (targetArr.length >= maxTeam) {
    return { ok: false, reason: 'TEAM_FULL' };
  }

  removePlayerFromArray(otherArr, user.id);
  targetArr.push({
    id: Number(user.id),
    name: user.first_name || 'Bahschi',
    username: user.username || null
  });

  return { ok: true, action: 'JOINED', lobby };
};

const canStartLobby = (lobby) => {
  const s = settingsManager.getSettings();
  return (
    lobby.forPlayers.length >= s.minTeamSize &&
    lobby.forPlayers.length <= s.maxTeamSize &&
    lobby.againstPlayers.length >= s.minTeamSize &&
    lobby.againstPlayers.length <= s.maxTeamSize
  );
};

const startGroupMatch = (bot, lobbyId, bypassSizeCheck) => {
  cleanupExpiredLobbies();
  const lobby = lobbies.get(lobbyId);
  if (!lobby) return { ok: false, reason: 'LOBBY_NOT_FOUND' };
  if (!bypassSizeCheck && !canStartLobby(lobby)) return { ok: false, reason: 'INVALID_TEAM_SIZES' };
  if (bypassSizeCheck && lobby.forPlayers.length + lobby.againstPlayers.length === 0) {
    return { ok: false, reason: 'EMPTY_LOBBY' };
  }

  lobbies.delete(lobbyId);

  const s = settingsManager.getSettings();
  const durationMs = s.debateDurationSec * 1000;
  const matchId = lobbyId;
  const now = Date.now();

  const match = {
    matchId,
    chatId: lobby.chatId,
    topic: lobby.topic,
    forPlayers: [...lobby.forPlayers],
    againstPlayers: [...lobby.againstPlayers],
    messages: [],
    lastMessageAt: {},
    startTime: now,
    endTime: now + durationMs,
    locked: false,
    verdict: null
  };

  activeMatches.set(matchId, match);

  timerManager.startTimers(
    `grp_${matchId}`,
    {
      onWarning60s: () => {
        const cur = activeMatches.get(matchId);
        if (!cur || cur.locked) return;
        emitMatchEvent(matchId, 'system_notice', {
          text: '⏳ Diqqat! Bahs tugashiga 1 daqiqa qoldi!'
        });
      },
      onWarning15s: () => {
        const cur = activeMatches.get(matchId);
        if (!cur || cur.locked) return;
        emitMatchEvent(matchId, 'system_notice', {
          text: '⚡ Oxirgi 15 soniya! Yakuniy fikrlaringizni yozing!'
        });
      },
      onEnd: () =>
        finishGroupMatch(bot, matchId).catch((err) => {
          logger.error(`finishGroupMatch kutilmagan xatolik: ${err.message}`);
        })
    },
    durationMs
  );

  return { ok: true, match };
};

const scheduleMatchCleanup = (matchId) => {
  const t = setTimeout(() => activeMatches.delete(matchId), FINISHED_MATCH_TTL_MS);
  t.unref?.();
};

const getMatch = (matchId) => activeMatches.get(matchId) ?? null;

const getActiveMatchesList = () => {
  const now = Date.now();
  return [...activeMatches.values()]
    .filter((m) => !m.locked)
    .map((m) => ({
      matchId: m.matchId,
      topicTitle: m.topic.title,
      forCount: m.forPlayers.length,
      againstCount: m.againstPlayers.length,
      messageCount: m.messages.length,
      remainingSeconds: Math.max(0, Math.round((m.endTime - now) / 1000))
    }));
};

const forceCloseGroupMatch = async (bot, matchId) => {
  const match = activeMatches.get(matchId);
  if (!match || match.locked) return false;

  match.locked = true;
  timerManager.clearTimers(`grp_${matchId}`);
  const stopVerdict = {
    winner: 'DRAW',
    for_score: 0,
    against_score: 0,
    for_feedback: "Bahs admin tomonidan to'xtatildi.",
    against_feedback: "Bahs admin tomonidan to'xtatildi.",
    verdict_summary: 'Guruh bahsi admin tomonidan majburan yakunlandi.'
  };
  match.verdict = stopVerdict;
  emitMatchEvent(matchId, 'match_finished', { verdict: stopVerdict });
  scheduleMatchCleanup(matchId);

  try {
    await bot.telegram.sendMessage(
      match.chatId,
      "🛑 <b>Guruh bahsi admin tomonidan to'xtatildi.</b>",
      { parse_mode: 'HTML' }
    );
  } catch {
    // Ignore telegram send errors
  }
  return true;
};

const getPlayerTeamInMatch = (match, userId) => {
  if (!match) return null;
  if (findPlayerInArray(match.forPlayers, userId)) return 'FOR';
  if (findPlayerInArray(match.againstPlayers, userId)) return 'AGAINST';
  return null;
};

const getPlayerInfoInMatch = (match, userId) => {
  if (!match) return null;
  return (
    findPlayerInArray(match.forPlayers, userId) ||
    findPlayerInArray(match.againstPlayers, userId)
  );
};

const addMatchMessage = (matchId, userId, rawText) => {
  const match = activeMatches.get(matchId);
  if (!match) return { ok: false, reason: 'MATCH_NOT_FOUND' };
  if (match.locked) return { ok: false, reason: 'MATCH_LOCKED' };

  const team = getPlayerTeamInMatch(match, userId);
  const player = getPlayerInfoInMatch(match, userId);
  if (!team || !player) return { ok: false, reason: 'NOT_A_PARTICIPANT' };

  const text = String(rawText || '').trim();
  if (!text) return { ok: false, reason: 'EMPTY' };
  if (text.length > config.MAX_MESSAGE_LENGTH) return { ok: false, reason: 'TOO_LONG' };
  if (moderation.containsLink(text)) return { ok: false, reason: 'LINK_BLOCKED' };
  if (moderation.containsProfanity(text)) return { ok: false, reason: 'PROFANITY_BLOCKED' };

  const now = Date.now();
  const uidKey = String(userId);
  if (now - (match.lastMessageAt[uidKey] || 0) < config.RATE_LIMIT_MS) {
    return { ok: false, reason: 'RATE_LIMITED' };
  }

  match.lastMessageAt[uidKey] = now;
  const msgObj = {
    role: team,
    userId: Number(userId),
    senderName: player.name,
    text,
    timestamp: now
  };
  match.messages.push(msgObj);
  emitMatchEvent(matchId, 'new_message', msgObj);
  return { ok: true, message: msgObj };
};

const finishGroupMatch = async (bot, matchId) => {
  const match = activeMatches.get(matchId);
  if (!match || match.locked) return;

  match.locked = true;
  timerManager.clearTimers(`grp_${matchId}`);

  emitMatchEvent(matchId, 'analyzing', {
    text: '⏰ Vaqt tugadi! AI Hakam jamoalar bahsini tahlil qilmoqda... ⚖️'
  });

  if (match.messages.length === 0) {
    const emptyVerdict = {
      winner: 'DRAW',
      for_score: 0,
      against_score: 0,
      for_feedback: "Jamoa a'zolari bahsda argument yubormadi.",
      against_feedback: "Jamoa a'zolari bahsda argument yubormadi.",
      verdict_summary: "Har ikki jamoa ham faollik ko'rsatmagani sababli bahs durang bilan yakunlandi."
    };
    match.verdict = emptyVerdict;
    emitMatchEvent(matchId, 'match_finished', { verdict: emptyVerdict });
    scheduleMatchCleanup(matchId);
    models.saveGroupDebate(match, emptyVerdict).catch((err) => {
      logger.error(`Guruh bahsini saqlashda xatolik: ${err.message}`);
    });
    try {
      await bot.telegram.sendMessage(
        match.chatId,
        '⏰ <b>Guruh bahsi yakunlandi!</b>\nHech qanday argument yuborilmagani sababli durang qayd etildi.',
        { parse_mode: 'HTML' }
      );
    } catch {
      // Ignore
    }
    return;
  }

  const aiMessages = match.messages.map((m) => ({
    role: m.role,
    text: `[${m.senderName}] ${m.text}`,
    timestamp: m.timestamp
  }));

  const verdict = await aiJudge.evaluateDebate(match.topic.title, aiMessages);
  match.verdict = verdict;
  emitMatchEvent(matchId, 'match_finished', { verdict });
  scheduleMatchCleanup(matchId);

  const s = settingsManager.getSettings();
  const forOutcome = verdict.winner === 'FOR' ? 'WIN' : verdict.winner === 'AGAINST' ? 'LOSS' : 'DRAW';
  const againstOutcome =
    verdict.winner === 'AGAINST' ? 'WIN' : verdict.winner === 'FOR' ? 'LOSS' : 'DRAW';

  const forElo = forOutcome === 'WIN' ? s.eloWin : forOutcome === 'LOSS' ? s.eloLoss : s.eloDraw;
  const againstElo =
    againstOutcome === 'WIN' ? s.eloWin : againstOutcome === 'LOSS' ? s.eloLoss : s.eloDraw;

  const updatePlayer = async (p, outcome, elo) => {
    try {
      await updatePlayerInner(p, outcome, elo);
    } catch (err) {
      logger.error(`Guruh o'yinchisi statistikasini yangilashda xatolik (${p.id}): ${err.message}`);
    }
  };

  const updatePlayerInner = async (p, outcome, elo) => {
    const u = await models.registerOrGetUser(p.id, p.username, p.name);
    const statRes = await models.updateUserStatsAfterDebate(u.user_id, outcome, elo);
    if (statRes?.questCompletedNow) {
      bot.telegram
        .sendMessage(
          p.id,
          `🎯 <b>Kunlik vazifa bajarildi!</b>\nBugun ${config.DAILY_QUEST_TARGET} ta bahsda qatnashganingiz uchun <b>+${config.DAILY_QUEST_BONUS_ELO} ELO</b> bonus berildi!`,
          { parse_mode: 'HTML' }
        )
        .catch(() => {});
    }
  };

  await Promise.all([
    ...match.forPlayers.map((fp) => updatePlayer(fp, forOutcome, forElo)),
    ...match.againstPlayers.map((ap) => updatePlayer(ap, againstOutcome, againstElo)),
    models.saveGroupDebate(match, verdict).catch((err) => {
      logger.error(`Guruh bahsini bazaga saqlashda xatolik: ${err.message}`);
    })
  ]);

  const winnerLabel =
    verdict.winner === 'FOR'
      ? "👍 FOR Jamoasi g'alaba qozondi!"
      : verdict.winner === 'AGAINST'
      ? "👎 AGAINST Jamoasi g'alaba qozondi!"
      : '🤝 Durang!';

  const groupMsg =
    '🏆 <b>GURUH BAHSI NATIJALARI</b>\n\n' +
    `📌 <b>Mavzu:</b> ${moderation.escapeHtml(match.topic.title)}\n` +
    `⚖️ <b>Natija:</b> ${winnerLabel}\n\n` +
    '📊 <b>Ballar:</b>\n' +
    `• 👍 FOR (${match.forPlayers.length} kishi): <b>${verdict.for_score}/10</b>\n` +
    `• 👎 AGAINST (${match.againstPlayers.length} kishi): <b>${verdict.against_score}/10</b>\n\n` +
    `💬 <b>👍 FOR izohi:</b> ${moderation.escapeHtml(verdict.for_feedback)}\n\n` +
    `💬 <b>👎 AGAINST izohi:</b> ${moderation.escapeHtml(verdict.against_feedback)}\n\n` +
    `📝 <b>AI Hakam xulosasi:</b>\n${moderation.escapeHtml(verdict.verdict_summary)}`;

  try {
    await bot.telegram.sendMessage(match.chatId, groupMsg, { parse_mode: 'HTML' });
  } catch (err) {
    logger.error(`Guruhga natija yuborishda xatolik: ${err.message}`);
  }
};

module.exports = {
  setWsBroadcaster,
  hasActiveLobbyInChat,
  createLobby,
  getLobby,
  deleteLobby,
  joinLobbyTeam,
  canStartLobby,
  startGroupMatch,
  getMatch,
  getActiveMatchesList,
  forceCloseGroupMatch,
  getPlayerTeamInMatch,
  getPlayerInfoInMatch,
  addMatchMessage,
  finishGroupMatch
};
