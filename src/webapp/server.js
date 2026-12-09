'use strict';

var http = require('http');
var path = require('path');
var express = require('express');
var WebSocket = require('ws');
var config = require('../config');
var telegramAuth = require('../utils/telegramAuth');
var groupMatchManager = require('../services/groupMatchManager');
var logger = require('../utils/logger');

// Maps matchId -> Set<wsClient>
var matchRooms = {};

var WS_RATE_WINDOW_MS = 5000;
var WS_MAX_MESSAGES_PER_WINDOW = 25;

function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function addClientToRoom(matchId, ws) {
  if (!matchRooms[matchId]) {
    matchRooms[matchId] = new Set();
  }
  matchRooms[matchId].add(ws);
}

function removeClientFromRoom(ws) {
  if (!ws.matchId || !matchRooms[ws.matchId]) {
    return;
  }
  matchRooms[ws.matchId].delete(ws);
  if (matchRooms[ws.matchId].size === 0) {
    delete matchRooms[ws.matchId];
  }
}

function sendJson(ws, type, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: type, payload: payload }));
  }
}

function broadcastToMatch(matchId, type, payload) {
  var room = matchRooms[matchId];
  if (!room) {
    return;
  }
  room.forEach(function (client) {
    sendJson(client, type, payload);
  });
}

function broadcastToTeam(matchId, team, type, payload, excludeUserId) {
  var room = matchRooms[matchId];
  if (!room) {
    return;
  }
  room.forEach(function (client) {
    if (
      client.team === team &&
      (excludeUserId === undefined || Number(client.userId) !== Number(excludeUserId))
    ) {
      sendJson(client, type, payload);
    }
  });
}

function findTeamClient(matchId, team, targetUserId) {
  var room = matchRooms[matchId];
  if (!room) {
    return null;
  }
  var found = null;
  room.forEach(function (client) {
    if (client.team === team && Number(client.userId) === Number(targetUserId)) {
      found = client;
    }
  });
  return found;
}

function getTeamVoicePeers(matchId, team, excludeUserId) {
  var room = matchRooms[matchId];
  var peers = [];
  if (!room) {
    return peers;
  }
  room.forEach(function (client) {
    if (
      client.team === team &&
      client.voiceActive &&
      Number(client.userId) !== Number(excludeUserId)
    ) {
      peers.push({
        userId: client.userId,
        name: client.userName,
        muted: Boolean(client.voiceMuted)
      });
    }
  });
  return peers;
}

function isValidSdp(sdp) {
  return (
    sdp &&
    typeof sdp === 'object' &&
    typeof sdp.type === 'string' &&
    typeof sdp.sdp === 'string' &&
    sdp.sdp.length <= 12000
  );
}

function isValidCandidate(candidate) {
  return (
    candidate &&
    typeof candidate === 'object' &&
    typeof candidate.candidate === 'string' &&
    candidate.candidate.length <= 2000
  );
}

function checkWsRateLimit(ws) {
  var now = Date.now();
  if (!ws.rateWindowStart || now - ws.rateWindowStart > WS_RATE_WINDOW_MS) {
    ws.rateWindowStart = now;
    ws.rateMsgCount = 1;
    return true;
  }
  ws.rateMsgCount += 1;
  return ws.rateMsgCount <= WS_MAX_MESSAGES_PER_WINDOW;
}

function startWebAppServer() {
  var app = express();
  app.disable('x-powered-by');

  // Security headers
  app.use(function (req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader(
      'Content-Security-Policy',
      "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
    );
    next();
  });

  var publicDir = path.join(__dirname, '..', '..', 'public');
  app.use(express.static(publicDir));

  app.get('/health', function (req, res) {
    res.json({ ok: true, devMode: config.DEV_MODE });
  });

  app.get('/api/ice-config', function (req, res) {
    var iceServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ];
    if (config.TURN_URL) {
      var turnEntry = { urls: config.TURN_URL };
      if (config.TURN_USERNAME) {
        turnEntry.username = config.TURN_USERNAME;
      }
      if (config.TURN_CREDENTIAL) {
        turnEntry.credential = config.TURN_CREDENTIAL;
      }
      iceServers.push(turnEntry);
    }
    res.json({ iceServers: iceServers });
  });

  var server = http.createServer(app);
  var wss = new WebSocket.Server({
    server: server,
    path: '/ws',
    maxPayload: 16384
  });

  groupMatchManager.setWsBroadcaster(function (matchId, eventName, payload) {
    broadcastToMatch(matchId, eventName, payload);
  });

  wss.on('connection', function (ws, req) {
    ws.authenticated = false;
    ws.voiceActive = false;
    ws.voiceMuted = false;
    ws.clientIp = (req && req.socket && req.socket.remoteAddress) || '';

    ws.on('message', function (raw) {
      if (!checkWsRateLimit(ws)) {
        logger.security('WS rate limit exceeded from ' + ws.clientIp);
        return sendJson(ws, 'warn_msg', {
          message: 'Juda ko\'p so\'rov yuborildi. Biroz kuting.'
        });
      }

      var data;
      try {
        data = JSON.parse(raw);
      } catch (e) {
        return;
      }

      if (!data || typeof data.type !== 'string') {
        return;
      }

      if (data.type === 'auth') {
        var userId = null;
        var userName = 'Bahschi';
        var matchId = typeof data.matchId === 'string' ? data.matchId : '';

        if (data.initData) {
          var authRes = telegramAuth.verifyTelegramInitData(data.initData, config.BOT_TOKEN);
          if (!authRes.valid) {
            logger.security('Failed Telegram initData auth from ' + ws.clientIp + ' (' + authRes.reason + ')');
            return sendJson(ws, 'error_msg', {
              message: 'Telegram autentifikatsiyasidan o\'tib bo\'lmadi. Iltimos, Mini Appni Telegram ichidan oching.'
            });
          }
          userId = Number(authRes.user.id);
          userName = authRes.user.first_name || 'Bahschi';
          if (!matchId && authRes.startParam && authRes.startParam.indexOf('match_') === 0) {
            matchId = authRes.startParam.slice(6);
          }
        } else if (config.DEV_MODE && data.devUserId) {
          if (!isLoopbackAddress(ws.clientIp)) {
            logger.security('Blocked non-loopback DEV_MODE auth attempt from ' + ws.clientIp);
            return sendJson(ws, 'error_msg', {
              message: 'DEV_MODE faqat localhost (127.0.0.1) dan ruxsat etilgan.'
            });
          }
          userId = Number(data.devUserId);
          userName = typeof data.devName === 'string' ? data.devName.slice(0, 64) : 'DevUser';
        } else {
          return sendJson(ws, 'error_msg', {
            message: 'Telegram autentifikatsiyasi talab qilinadi (yoki localhost DEV_MODE uchun ?devUserId= kiriting).'
          });
        }

        if (!matchId || !/^[a-f0-9]+$/.test(matchId)) {
          return sendJson(ws, 'error_msg', {
            message: 'Noto\'g\'ri bahs identifikatori.'
          });
        }

        var match = groupMatchManager.getMatch(matchId);
        if (!match) {
          return sendJson(ws, 'error_msg', {
            message: 'Bahs topilmadi yoki allaqachon yakunlangan.'
          });
        }

        var team = groupMatchManager.getPlayerTeamInMatch(match, userId);
        if (!team) {
          return sendJson(ws, 'error_msg', {
            message: 'Siz bu guruh bahsi ishtirokchisi emassiz (ID: ' + userId + ').'
          });
        }

        ws.authenticated = true;
        ws.userId = userId;
        ws.userName = userName;
        ws.matchId = matchId;
        ws.team = team;

        addClientToRoom(matchId, ws);

        return sendJson(ws, 'match_state', {
          matchId: match.matchId,
          topic: match.topic,
          myTeam: team,
          myUserId: userId,
          startTime: match.startTime,
          endTime: match.endTime,
          forPlayers: match.forPlayers,
          againstPlayers: match.againstPlayers,
          messages: match.messages,
          locked: match.locked,
          verdict: match.verdict,
          voicePeers: getTeamVoicePeers(matchId, team, userId)
        });
      }

      if (!ws.authenticated) {
        return sendJson(ws, 'error_msg', { message: 'Avval autentifikatsiyadan o\'ting.' });
      }

      if (data.type === 'send_message') {
        var msgRes = groupMatchManager.addMatchMessage(ws.matchId, ws.userId, data.text);
        if (!msgRes.ok) {
          var errMap = {
            MATCH_LOCKED: 'Bahs vaqti tugagan.',
            TOO_LONG: 'Xabar juda uzun (maks. 500 belgi).',
            LINK_BLOCKED: 'Havolalar yuborish taqiqlangan!',
            PROFANITY_BLOCKED: 'Haqoratli so\'zlar taqiqlanadi!',
            RATE_LIMITED: 'Juda tez yozmoqdasiz! 2 soniya kuting.'
          };
          return sendJson(ws, 'warn_msg', {
            message: errMap[msgRes.reason] || 'Xabar yuborilmadi.'
          });
        }
        return;
      }

      // Team-Only Voice Chat Signaling (strictly isolated per matchId + team)
      if (data.type === 'voice_join') {
        ws.voiceActive = true;
        ws.voiceMuted = false;
        var existingPeers = getTeamVoicePeers(ws.matchId, ws.team, ws.userId);
        sendJson(ws, 'voice_peers', { peers: existingPeers });
        broadcastToTeam(
          ws.matchId,
          ws.team,
          'voice_peer_joined',
          { userId: ws.userId, name: ws.userName, muted: false },
          ws.userId
        );
        return;
      }

      if (data.type === 'voice_leave') {
        ws.voiceActive = false;
        broadcastToTeam(
          ws.matchId,
          ws.team,
          'voice_peer_left',
          { userId: ws.userId },
          ws.userId
        );
        return;
      }

      if (data.type === 'voice_mute') {
        ws.voiceMuted = Boolean(data.muted);
        broadcastToTeam(
          ws.matchId,
          ws.team,
          'voice_peer_muted',
          { userId: ws.userId, muted: ws.voiceMuted },
          ws.userId
        );
        return;
      }

      if (
        data.type === 'webrtc_offer' ||
        data.type === 'webrtc_answer' ||
        data.type === 'webrtc_ice'
      ) {
        var targetId = Number(data.targetUserId);
        if (!isFinite(targetId) || targetId === ws.userId) {
          return;
        }
        if ((data.type === 'webrtc_offer' || data.type === 'webrtc_answer') && !isValidSdp(data.sdp)) {
          return;
        }
        if (data.type === 'webrtc_ice' && !isValidCandidate(data.candidate)) {
          return;
        }

        var targetClient = findTeamClient(ws.matchId, ws.team, targetId);
        if (targetClient) {
          sendJson(targetClient, data.type, {
            fromUserId: ws.userId,
            fromName: ws.userName,
            sdp: data.sdp || null,
            candidate: data.candidate || null
          });
        }
      }
    });

    ws.on('close', function () {
      if (ws.authenticated && ws.voiceActive) {
        broadcastToTeam(
          ws.matchId,
          ws.team,
          'voice_peer_left',
          { userId: ws.userId },
          ws.userId
        );
      }
      removeClientFromRoom(ws);
    });
  });

  return new Promise(function (resolve) {
    server.listen(config.WEBAPP_PORT, function () {
      logger.info('Mini App & Voice Signaling server ishga tushdi: ' + config.WEBAPP_URL);
      resolve({ app: app, server: server, wss: wss });
    });
  });
}

module.exports = {
  startWebAppServer: startWebAppServer
};
