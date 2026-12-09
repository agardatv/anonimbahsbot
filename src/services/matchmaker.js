'use strict';

const topicQueues = new Map();
const userQueueMap = new Map();
const activeUserSessionMap = new Map();

const ensureTopicBucket = (topicId) => {
  const key = String(topicId);
  if (!topicQueues.has(key)) {
    topicQueues.set(key, { FOR: [], AGAINST: [] });
  }
  return topicQueues.get(key);
};

const isUserInQueue = (userId) => userQueueMap.has(String(userId));
const getUserQueueInfo = (userId) => userQueueMap.get(String(userId)) ?? null;
const isUserInActiveDebate = (userId) => activeUserSessionMap.has(String(userId));
const setUserActiveSession = (userId, sessionId) => activeUserSessionMap.set(String(userId), sessionId);
const clearUserActiveSession = (userId) => activeUserSessionMap.delete(String(userId));
const getUserActiveSessionId = (userId) => activeUserSessionMap.get(String(userId)) ?? null;

const leaveQueue = (userId) => {
  const uid = String(userId);
  const entry = userQueueMap.get(uid);
  if (!entry) return null;

  const bucket = ensureTopicBucket(entry.topicId);
  const list = bucket[entry.stance];
  const idx = list.findIndex((item) => String(item.userId) === uid);
  if (idx !== -1) list.splice(idx, 1);

  userQueueMap.delete(uid);
  return entry;
};

const joinOrMatch = (userId, chatId, topicId, stance, waitMessageId) => {
  const uid = String(userId);
  if (isUserInActiveDebate(uid)) return { status: 'ALREADY_IN_DEBATE' };
  if (isUserInQueue(uid)) return { status: 'ALREADY_IN_QUEUE', entry: userQueueMap.get(uid) };

  const oppositeStance = stance === 'FOR' ? 'AGAINST' : 'FOR';
  const bucket = ensureTopicBucket(topicId);
  const oppositeList = bucket[oppositeStance];

  const currentEntry = {
    userId: Number(userId),
    chatId: Number(chatId),
    topicId: Number(topicId),
    stance,
    waitMessageId: waitMessageId ?? null,
    joinedAt: Date.now()
  };

  const matchedIndex = oppositeList.findIndex((item) => String(item.userId) !== uid);
  if (matchedIndex !== -1) {
    const [opponent] = oppositeList.splice(matchedIndex, 1);
    userQueueMap.delete(String(opponent.userId));
    return {
      status: 'MATCHED',
      userFor: stance === 'FOR' ? currentEntry : opponent,
      userAgainst: stance === 'AGAINST' ? currentEntry : opponent
    };
  }

  bucket[stance].push(currentEntry);
  userQueueMap.set(uid, currentEntry);
  return { status: 'QUEUED', entry: currentEntry };
};

const findQuickMatch = (userId, chatId) => {
  const uid = String(userId);
  if (isUserInActiveDebate(uid)) return { status: 'ALREADY_IN_DEBATE' };
  if (isUserInQueue(uid)) return { status: 'ALREADY_IN_QUEUE', entry: userQueueMap.get(uid) };

  let bestOpponent = null;
  for (const bucket of topicQueues.values()) {
    for (const stance of ['FOR', 'AGAINST']) {
      for (const candidate of bucket[stance]) {
        if (String(candidate.userId) !== uid) {
          if (!bestOpponent || candidate.joinedAt < bestOpponent.joinedAt) {
            bestOpponent = candidate;
          }
        }
      }
    }
  }

  if (!bestOpponent) return { status: 'NONE_WAITING' };

  leaveQueue(bestOpponent.userId);

  const myStance = bestOpponent.stance === 'FOR' ? 'AGAINST' : 'FOR';
  const myEntry = {
    userId: Number(userId),
    chatId: Number(chatId),
    topicId: Number(bestOpponent.topicId),
    stance: myStance,
    waitMessageId: null,
    joinedAt: Date.now()
  };

  return {
    status: 'MATCHED',
    topicId: Number(bestOpponent.topicId),
    userFor: myStance === 'FOR' ? myEntry : bestOpponent,
    userAgainst: myStance === 'AGAINST' ? myEntry : bestOpponent
  };
};

const getTopicQueueCounts = () => {
  const counts = {};
  for (const [k, b] of topicQueues.entries()) {
    const total = b.FOR.length + b.AGAINST.length;
    if (total > 0) {
      counts[k] = { FOR: b.FOR.length, AGAINST: b.AGAINST.length, total };
    }
  }
  return counts;
};

const getQueueStats = () => ({
  totalWaiting: userQueueMap.size,
  activeDebaters: activeUserSessionMap.size
});

module.exports = {
  isUserInQueue,
  getUserQueueInfo,
  isUserInActiveDebate,
  setUserActiveSession,
  clearUserActiveSession,
  getUserActiveSessionId,
  leaveQueue,
  joinOrMatch,
  findQuickMatch,
  getTopicQueueCounts,
  getQueueStats
};
