'use strict';

const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const config = require('../config');
const telegramAuth = require('../utils/telegramAuth');
const groupMatchManager = require('../services/groupMatchManager');
const logger = require('../utils/logger');

const matchRooms = new Map();

const WS_RATE_WINDOW_MS = 5000;
const WS_MAX_MESSAGES_PER_WINDOW = 25;

const isLoopbackAddress = (addr) =>
  addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

const addClientToRoom = (matchId, ws) => {
  if (!matchRooms.has(matchId)) {
    matchRooms.set(matchId, new Set());
  }
  matchRooms.get(matchId).add(ws);
};

const removeClientFromRoom = (ws) => {
  if (!ws.matchId || !matchRooms.has(ws.matchId)) return;
  const room = matchRooms.get(ws.matchId);
  room.delete(ws);
  if (room.size === 0) {
    matchRooms.delete(ws.matchId);
  }
};

const sendJson = (ws, type, payload) => {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, payload }));
  }
};

const broadcastToMatch = (matchId, type, payload) => {
  const room = matchRooms.get(matchId);
  if (!room) return;
  for (const client of room) {
    sendJson(client, type, payload);
  }
};

const broadcastToTeam = (matchId, team, type, payload, excludeUserId) => {
  const room = matchRooms.get(matchId);
  if (!room) return;
  for (const client of room) {
    if (
      client.team === team &&
      (excludeUserId === undefined || Number(client.userId) !== Number(excludeUserId))
    ) {
      sendJson(client, type, payload);
    }
  }
};

const findTeamClient = (matchId, team, targetUserId) => {
  const room = matchRooms.get(matchId);
  if (!room) return null;
  for (const client of room) {
    if (client.team === team && Number(client.userId) === Number(targetUserId)) {
      return client;
    }
  }
  return null;
};

const getTeamVoicePeers = (matchId, team, excludeUserId) => {
  const room = matchRooms.get(matchId);
  if (!room) return [];
  const peers = [];
  for (const client of room) {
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
  }
  return peers;
};

const isValidSdp = (sdp) =>
  Boolean(
    sdp &&
      typeof sdp === 'object' &&
      typeof sdp.type === 'string' &&
      typeof sdp.sdp === 'string' &&
      sdp.sdp.length <= 12000
  );

const isValidCandidate = (candidate) =>
  Boolean(
    candidate &&
      typeof candidate === 'object' &&
      typeof candidate.candidate === 'string' &&
      candidate.candidate.length <= 2000
  );

const checkWsRateLimit = (ws) => {
  const now = Date.now();
  if (!ws.rateWindowStart || now - ws.rateWindowStart > WS_RATE_WINDOW_MS) {
    ws.rateWindowStart = now;
    ws.rateMsgCount = 1;
    return true;
  }
  ws.rateMsgCount += 1;
  return ws.rateMsgCount <= WS_MAX_MESSAGES_PER_WINDOW;
};

const startWebAppServer = () => {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader(
      'Content-Security-Policy',
      "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
    );
    next();
  });

  const publicDir = path.join(__dirname, '..', '..', 'public');
  app.use(express.static(publicDir));

  app.get('/health', (req, res) => {
    res.json({ ok: true, devMode: config.DEV_MODE, node: process.version });
  });

  app.get('/api/ice-config', (req, res) => {
    const iceServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ];
    if (config.TURN_URL) {
      const turnEntry = { urls: config.TURN_URL };
      if (config.TURN_USERNAME) turnEntry.username = config.TURN_USERNAME;
      if (config.TURN_CREDENTIAL) turnEntry.credential = config.TURN_CREDENTIAL;
      iceServers.push(turnEntry);
    }
    res.json({ iceServers });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 16384
  });

  groupMatchManager.setWsBroadcaster((matchId, eventName, payload) => {
    broadcastToMatch(matchId, eventName, payload);
  });

  wss.on('connection', (ws, req) => {
    ws.authenticated = false;
    ws.voiceActive = false;
    ws.voiceMuted = false;
    ws.clientIp = req?.socket?.remoteAddress || '';
    // Reverse proxy (nginx/ngrok/cloudflared) ortida barcha ulanishlar loopback ko'rinadi:
    // proxy sarlavhasi bor bo'lsa, so'rov tashqaridan kelgan deb hisoblanadi.
    ws.viaProxy = Boolean(
      req?.headers?.['x-forwarded-for'] || req?.headers?.forwarded || req?.headers?.['x-real-ip']
    );

    // Muhim: 'error' tinglovchisi bo'lmasa, maxPayload oshganda butun jarayon qulaydi.
    ws.on('error', (err) => {
      logger.warn(`WS xatolik (${ws.clientIp}): ${err.message}`);
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;

      if (!checkWsRateLimit(ws)) {
        logger.security(`WS rate limit exceeded from ${ws.clientIp}`);
        return sendJson(ws, 'warn_msg', {
          message: "Juda ko'p so'rov yuborildi. Biroz kuting."
        });
      }

      let data;
      try {
        data = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }

      if (!data || typeof data.type !== 'string') return;

      if (data.type === 'auth') {
        let userId = null;
        let userName = 'Bahschi';
        let matchId = typeof data.matchId === 'string' ? data.matchId : '';

        if (data.initData) {
          const authRes = telegramAuth.verifyTelegramInitData(data.initData, config.BOT_TOKEN);
          if (!authRes.valid) {
            logger.security(`Failed Telegram initData auth from ${ws.clientIp} (${authRes.reason})`);
            return sendJson(ws, 'error_msg', {
              message:
                "Telegram autentifikatsiyasidan o'tib bo'lmadi. Iltimos, Mini Appni Telegram ichidan oching."
            });
          }
          userId = Number(authRes.user.id);
          userName = authRes.user.first_name || 'Bahschi';
          if (!matchId && authRes.startParam?.startsWith('match_')) {
            matchId = authRes.startParam.slice(6);
          }
        } else if (config.DEV_MODE && data.devUserId) {
          if (ws.viaProxy || !isLoopbackAddress(ws.clientIp)) {
            logger.security(`Blocked non-loopback DEV_MODE auth attempt from ${ws.clientIp}`);
            return sendJson(ws, 'error_msg', {
              message: 'DEV_MODE faqat localhost (127.0.0.1) dan ruxsat etilgan.'
            });
          }
          userId = Number(data.devUserId);
          userName = typeof data.devName === 'string' ? data.devName.slice(0, 64) : 'DevUser';
        } else {
          return sendJson(ws, 'error_msg', {
            message:
              'Telegram autentifikatsiyasi talab qilinadi (yoki localhost DEV_MODE uchun ?devUserId= kiriting).'
          });
        }

        if (!matchId) {
          return sendJson(ws, 'error_msg', {
            message:
              "Bu Mini App faqat guruh bahsi ichida ochiladi. Telegram guruhida /newdebate buyrug'ini bering va bahs boshlangach, botdan kelgan tugma orqali kiring."
          });
        }

        if (!/^[a-f0-9]+$/.test(matchId)) {
          return sendJson(ws, 'error_msg', { message: "Noto'g'ri bahs identifikatori." });
        }

        const match = groupMatchManager.getMatch(matchId);
        if (!match) {
          return sendJson(ws, 'error_msg', {
            message: 'Bahs topilmadi yoki allaqachon yakunlangan.'
          });
        }

        const team = groupMatchManager.getPlayerTeamInMatch(match, userId);
        if (!team) {
          return sendJson(ws, 'error_msg', {
            message: `Siz bu guruh bahsi ishtirokchisi emassiz (ID: ${userId}).`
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
        return sendJson(ws, 'error_msg', { message: "Avval autentifikatsiyadan o'ting." });
      }

      if (data.type === 'send_message') {
        const msgRes = groupMatchManager.addMatchMessage(ws.matchId, ws.userId, data.text);
        if (!msgRes.ok) {
          const errMap = {
            MATCH_LOCKED: 'Bahs vaqti tugagan.',
            TOO_LONG: 'Xabar juda uzun (maks. 500 belgi).',
            LINK_BLOCKED: 'Havolalar yuborish taqiqlangan!',
            PROFANITY_BLOCKED: "Haqoratli so'zlar taqiqlanadi!",
            RATE_LIMITED: 'Juda tez yozmoqdasiz! 2 soniya kuting.'
          };
          return sendJson(ws, 'warn_msg', {
            message: errMap[msgRes.reason] || 'Xabar yuborilmadi.'
          });
        }
        return;
      }

      if (data.type === 'voice_join') {
        ws.voiceActive = true;
        ws.voiceMuted = false;
        const existingPeers = getTeamVoicePeers(ws.matchId, ws.team, ws.userId);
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
        const targetId = Number(data.targetUserId);
        if (!Number.isFinite(targetId) || targetId === ws.userId) return;
        if ((data.type === 'webrtc_offer' || data.type === 'webrtc_answer') && !isValidSdp(data.sdp)) {
          return;
        }
        if (data.type === 'webrtc_ice' && !isValidCandidate(data.candidate)) {
          return;
        }

        const targetClient = findTeamClient(ws.matchId, ws.team, targetId);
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

    ws.on('close', () => {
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

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.WEBAPP_PORT, () => {
      server.removeListener('error', reject);
      server.on('error', (err) => logger.error(`HTTP server xatolik: ${err.message}`));
      logger.info(`Mini App & Voice Signaling server ishga tushdi: ${config.WEBAPP_URL}`);
      resolve({ app, server, wss });
    });
  });
};

module.exports = {
  startWebAppServer
};
