'use strict';

var crypto = require('crypto');
var config = require('../config');
var models = require('../database/models');
var aiJudge = require('./aiJudge');
var timerManager = require('./timerManager');
var settingsManager = require('./settingsManager');
var moderation = require('../utils/moderation');
var logger = require('../utils/logger');

// Maps lobbyId -> GroupLobby
var lobbies = {};

// Maps matchId -> GroupMatch
var activeMatches = {};

var LOBBY_EXPIRY_MS = 15 * 60 * 1000; // 15 minutes
var wsBroadcaster = null;

function setWsBroadcaster(fn) {
  wsBroadcaster = fn;
}

function emitMatchEvent(matchId, eventName, payload) {
  if (typeof wsBroadcaster === 'function') {
    wsBroadcaster(matchId, eventName, payload);
  }
}

function generateId() {
  return crypto.randomBytes(8).toString('hex');
}

function cleanupExpiredLobbies() {
  var now = Date.now();
  var keys = Object.keys(lobbies);
  for (var i = 0; i < keys.length; i++) {
    var l = lobbies[keys[i]];
    if (l && now - l.createdAt > LOBBY_EXPIRY_MS) {
      delete lobbies[keys[i]];
    }
  }
}

function hasActiveLobbyInChat(chatId) {
  cleanupExpiredLobbies();
  var targetChatId = Number(chatId);
  var keys = Object.keys(lobbies);
  for (var i = 0; i < keys.length; i++) {
    if (lobbies[keys[i]] && lobbies[keys[i]].chatId === targetChatId) {
      return lobbies[keys[i]];
    }
  }
  return null;
}

function createLobby(chatId, creatorId, topic) {
  cleanupExpiredLobbies();
  var lobbyId = generateId();
  var lobby = {
    lobbyId: lobbyId,
    chatId: Number(chatId),
    creatorId: Number(creatorId),
    topic: topic,
    messageId: null,
    forPlayers: [],
    againstPlayers: [],
    createdAt: Date.now()
  };
  lobbies[lobbyId] = lobby;
  return lobby;
}

function getLobby(lobbyId) {
  cleanupExpiredLobbies();
  return lobbies[lobbyId] || null;
}

function deleteLobby(lobbyId) {
  delete lobbies[lobbyId];
}

function removePlayerFromArray(arr, userId) {
  for (var i = 0; i < arr.length; i++) {
    if (Number(arr[i].id) === Number(userId)) {
      arr.splice(i, 1);
      return true;
    }
  }
  return false;
}

function findPlayerInArray(arr, userId) {
  for (var i = 0; i < arr.length; i++) {
    if (Number(arr[i].id) === Number(userId)) {
      return arr[i];
    }
  }
  return null;
}

function joinLobbyTeam(lobbyId, user, team) {
  cleanupExpiredLobbies();
  var lobby = lobbies[lobbyId];
  if (!lobby) {
    return { ok: false, reason: 'LOBBY_NOT_FOUND' };
  }

  var maxTeam = settingsManager.getSettings().maxTeamSize;
  var targetArr = team === 'FOR' ? lobby.forPlayers : lobby.againstPlayers;
  var otherArr = team === 'FOR' ? lobby.againstPlayers : lobby.forPlayers;

  if (findPlayerInArray(targetArr, user.id)) {
    removePlayerFromArray(targetArr, user.id);
    return { ok: true, action: 'LEFT', lobby: lobby };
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

  return { ok: true, action: 'JOINED', lobby: lobby };
}

function canStartLobby(lobby) {
  var s = settingsManager.getSettings();
  return (
    lobby.forPlayers.length >= s.minTeamSize &&
    lobby.forPlayers.length <= s.maxTeamSize &&
    lobby.againstPlayers.length >= s.minTeamSize &&
    lobby.againstPlayers.length <= s.maxTeamSize
  );
}

function startGroupMatch(bot, lobbyId, bypassSizeCheck) {
  cleanupExpiredLobbies();
  var lobby = lobbies[lobbyId];
  if (!lobby) {
    return { ok: false, reason: 'LOBBY_NOT_FOUND' };
  }
  if (!bypassSizeCheck && !canStartLobby(lobby)) {
    return { ok: false, reason: 'INVALID_TEAM_SIZES' };
  }
  if (bypassSizeCheck && lobby.forPlayers.length + lobby.againstPlayers.length === 0) {
    return { ok: false, reason: 'EMPTY_LOBBY' };
  }

  delete lobbies[lobbyId];

  var s = settingsManager.getSettings();
  var durationMs = s.debateDurationSec * 1000;
  var matchId = lobbyId;
  var now = Date.now();
  var match = {
    matchId: matchId,
    chatId: lobby.chatId,
    topic: lobby.topic,
    forPlayers: lobby.forPlayers.slice(),
    againstPlayers: lobby.againstPlayers.slice(),
    messages: [],
    lastMessageAt: {},
    startTime: now,
    endTime: now + durationMs,
    locked: false,
    verdict: null
  };

  activeMatches[matchId] = match;

  var timerKey = 'grp_' + matchId;
  timerManager.startTimers(
    timerKey,
    {
      onWarning60s: function () {
        if (!activeMatches[matchId] || activeMatches[matchId].locked) {
          return;
        }
        emitMatchEvent(matchId, 'system_notice', {
          text: '⏳ Diqqat! Bahs tugashiga 1 daqiqa qoldi!'
        });
      },
      onWarning15s: function () {
        if (!activeMatches[matchId] || activeMatches[matchId].locked) {
          return;
        }
        emitMatchEvent(matchId, 'system_notice', {
          text: '⚡ Oxirgi 15 soniya! Yakuniy fikrlaringizni yozing!'
        });
      },
      onEnd: function () {
        finishGroupMatch(bot, matchId);
      }
    },
    durationMs
  );

  return { ok: true, match: match };
}

function getMatch(matchId) {
  return activeMatches[matchId] || null;
}

function getActiveMatchesList() {
  var keys = Object.keys(activeMatches);
  var now = Date.now();
  var list = [];
  for (var i = 0; i < keys.length; i++) {
    var m = activeMatches[keys[i]];
    if (!m.locked) {
      list.push({
        matchId: m.matchId,
        topicTitle: m.topic.title,
        forCount: m.forPlayers.length,
        againstCount: m.againstPlayers.length,
        messageCount: m.messages.length,
        remainingSeconds: Math.max(0, Math.round((m.endTime - now) / 1000))
      });
    }
  }
  return list;
}

function forceCloseGroupMatch(bot, matchId) {
  var match = activeMatches[matchId];
  if (!match || match.locked) {
    return Promise.resolve(false);
  }
  match.locked = true;
  timerManager.clearTimers('grp_' + matchId);
  var stopVerdict = {
    winner: 'DRAW',
    for_score: 0,
    against_score: 0,
    for_feedback: 'Bahs admin tomonidan to\'xtatildi.',
    against_feedback: 'Bahs admin tomonidan to\'xtatildi.',
    verdict_summary: 'Guruh bahsi admin tomonidan majburan yakunlandi.'
  };
  match.verdict = stopVerdict;
  emitMatchEvent(matchId, 'match_finished', { verdict: stopVerdict });
  return bot.telegram
    .sendMessage(match.chatId, '🛑 <b>Guruh bahsi admin tomonidan to\'xtatildi.</b>', {
      parse_mode: 'HTML'
    })
    .then(function () {
      return true;
    })
    .catch(function () {
      return true;
    });
}

function getPlayerTeamInMatch(match, userId) {
  if (!match) {
    return null;
  }
  if (findPlayerInArray(match.forPlayers, userId)) {
    return 'FOR';
  }
  if (findPlayerInArray(match.againstPlayers, userId)) {
    return 'AGAINST';
  }
  return null;
}

function getPlayerInfoInMatch(match, userId) {
  if (!match) {
    return null;
  }
  return (
    findPlayerInArray(match.forPlayers, userId) ||
    findPlayerInArray(match.againstPlayers, userId)
  );
}

function addMatchMessage(matchId, userId, rawText) {
  var match = activeMatches[matchId];
  if (!match) {
    return { ok: false, reason: 'MATCH_NOT_FOUND' };
  }
  if (match.locked) {
    return { ok: false, reason: 'MATCH_LOCKED' };
  }

  var team = getPlayerTeamInMatch(match, userId);
  var player = getPlayerInfoInMatch(match, userId);
  if (!team || !player) {
    return { ok: false, reason: 'NOT_A_PARTICIPANT' };
  }

  var text = String(rawText || '').trim();
  if (!text) {
    return { ok: false, reason: 'EMPTY' };
  }
  if (text.length > config.MAX_MESSAGE_LENGTH) {
    return { ok: false, reason: 'TOO_LONG' };
  }
  if (moderation.containsLink(text)) {
    return { ok: false, reason: 'LINK_BLOCKED' };
  }
  if (moderation.containsProfanity(text)) {
    return { ok: false, reason: 'PROFANITY_BLOCKED' };
  }

  var now = Date.now();
  var uidKey = String(userId);
  if (now - (match.lastMessageAt[uidKey] || 0) < config.RATE_LIMIT_MS) {
    return { ok: false, reason: 'RATE_LIMITED' };
  }

  match.lastMessageAt[uidKey] = now;

  var msgObj = {
    role: team,
    userId: Number(userId),
    senderName: player.name,
    text: text,
    timestamp: now
  };
  match.messages.push(msgObj);

  emitMatchEvent(matchId, 'new_message', msgObj);
  return { ok: true, message: msgObj };
}

function finishGroupMatch(bot, matchId) {
  var match = activeMatches[matchId];
  if (!match || match.locked) {
    return Promise.resolve();
  }

  match.locked = true;
  timerManager.clearTimers('grp_' + matchId);

  emitMatchEvent(matchId, 'analyzing', {
    text: '⏰ Vaqt tugadi! AI Hakam jamoalar bahsini tahlil qilmoqda... ⚖️'
  });

  if (match.messages.length === 0) {
    var emptyVerdict = {
      winner: 'DRAW',
      for_score: 0,
      against_score: 0,
      for_feedback: 'Jamoa a\'zolari bahsda argument yubormadi.',
      against_feedback: 'Jamoa a\'zolari bahsda argument yubormadi.',
      verdict_summary: 'Har ikki jamoa ham faollik ko\'rsatmagani sababli bahs durang bilan yakunlandi.'
    };
    match.verdict = emptyVerdict;
    emitMatchEvent(matchId, 'match_finished', { verdict: emptyVerdict });
    models.saveGroupDebate(match, emptyVerdict).catch(function (err) {
      logger.error('Guruh bahsini saqlashda xatolik:', err.message);
    });
    return bot.telegram
      .sendMessage(
        match.chatId,
        '⏰ <b>Guruh bahsi yakunlandi!</b>\nHech qanday argument yuborilmagani sababli durang qayd etildi.',
        { parse_mode: 'HTML' }
      )
      .catch(function () {});
  }

  var aiMessages = match.messages.map(function (m) {
    return {
      role: m.role,
      text: '[' + m.senderName + '] ' + m.text,
      timestamp: m.timestamp
    };
  });

  return aiJudge.evaluateDebate(match.topic.title, aiMessages).then(function (verdict) {
    match.verdict = verdict;
    emitMatchEvent(matchId, 'match_finished', { verdict: verdict });

    var s = settingsManager.getSettings();
    var forOutcome =
      verdict.winner === 'FOR' ? 'WIN' : verdict.winner === 'AGAINST' ? 'LOSS' : 'DRAW';
    var againstOutcome =
      verdict.winner === 'AGAINST' ? 'WIN' : verdict.winner === 'FOR' ? 'LOSS' : 'DRAW';

    var forElo =
      forOutcome === 'WIN' ? s.eloWin : forOutcome === 'LOSS' ? s.eloLoss : s.eloDraw;
    var againstElo =
      againstOutcome === 'WIN' ? s.eloWin : againstOutcome === 'LOSS' ? s.eloLoss : s.eloDraw;

    var dbUpdates = [];
    for (var i = 0; i < match.forPlayers.length; i++) {
      (function (fp) {
        dbUpdates.push(
          models
            .registerOrGetUser(fp.id, fp.username, fp.name)
            .then(function (u) {
              return models.updateUserStatsAfterDebate(u.user_id, forOutcome, forElo);
            })
            .then(function (statRes) {
              if (statRes && statRes.questCompletedNow) {
                bot.telegram
                  .sendMessage(
                    fp.id,
                    '🎯 <b>Kunlik vazifa bajarildi!</b>\nBugun ' +
                      config.DAILY_QUEST_TARGET +
                      ' ta bahsda qatnashganingiz uchun <b>+' +
                      config.DAILY_QUEST_BONUS_ELO +
                      ' ELO</b> bonus berildi!',
                    { parse_mode: 'HTML' }
                  )
                  .catch(function () {});
              }
            })
        );
      })(match.forPlayers[i]);
    }
    for (var j = 0; j < match.againstPlayers.length; j++) {
      (function (ap) {
        dbUpdates.push(
          models
            .registerOrGetUser(ap.id, ap.username, ap.name)
            .then(function (u) {
              return models.updateUserStatsAfterDebate(u.user_id, againstOutcome, againstElo);
            })
            .then(function (statRes) {
              if (statRes && statRes.questCompletedNow) {
                bot.telegram
                  .sendMessage(
                    ap.id,
                    '🎯 <b>Kunlik vazifa bajarildi!</b>\nBugun ' +
                      config.DAILY_QUEST_TARGET +
                      ' ta bahsda qatnashganingiz uchun <b>+' +
                      config.DAILY_QUEST_BONUS_ELO +
                      ' ELO</b> bonus berildi!',
                    { parse_mode: 'HTML' }
                  )
                  .catch(function () {});
              }
            })
        );
      })(match.againstPlayers[j]);
    }

    dbUpdates.push(
      models.saveGroupDebate(match, verdict).catch(function (err) {
        logger.error('Guruh bahsini bazaga saqlashda xatolik:', err.message);
      })
    );

    return Promise.all(dbUpdates).then(function () {
      var winnerLabel =
        verdict.winner === 'FOR'
          ? '👍 FOR Jamoasi g\'alaba qozondi!'
          : verdict.winner === 'AGAINST'
          ? '👎 AGAINST Jamoasi g\'alaba qozondi!'
          : '🤝 Durang!';

      var groupMsg =
        '🏆 <b>GURUH BAHSI NATIJALARI</b>\n\n' +
        '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(match.topic.title) + '\n' +
        '⚖️ <b>Natija:</b> ' + winnerLabel + '\n\n' +
        '📊 <b>Ballar:</b>\n' +
        '• 👍 FOR (' + match.forPlayers.length + ' kishi): <b>' + verdict.for_score + '/10</b>\n' +
        '• 👎 AGAINST (' + match.againstPlayers.length + ' kishi): <b>' + verdict.against_score + '/10</b>\n\n' +
        '💬 <b>👍 FOR izohi:</b> ' + moderation.escapeHtml(verdict.for_feedback) + '\n\n' +
        '💬 <b>👎 AGAINST izohi:</b> ' + moderation.escapeHtml(verdict.against_feedback) + '\n\n' +
        '📝 <b>AI Hakam xulosasi:</b>\n' + moderation.escapeHtml(verdict.verdict_summary);

      return bot.telegram
        .sendMessage(match.chatId, groupMsg, { parse_mode: 'HTML' })
        .catch(function (err) {
          logger.error('Guruhga natija yuborishda xatolik:', err.message);
        });
    });
  });
}

module.exports = {
  setWsBroadcaster: setWsBroadcaster,
  hasActiveLobbyInChat: hasActiveLobbyInChat,
  createLobby: createLobby,
  getLobby: getLobby,
  deleteLobby: deleteLobby,
  joinLobbyTeam: joinLobbyTeam,
  canStartLobby: canStartLobby,
  startGroupMatch: startGroupMatch,
  getMatch: getMatch,
  getActiveMatchesList: getActiveMatchesList,
  forceCloseGroupMatch: forceCloseGroupMatch,
  getPlayerTeamInMatch: getPlayerTeamInMatch,
  getPlayerInfoInMatch: getPlayerInfoInMatch,
  addMatchMessage: addMatchMessage,
  finishGroupMatch: finishGroupMatch
};
