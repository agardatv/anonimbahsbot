'use strict';

// Structure: { [topicId]: { FOR: Array<QueueEntry>, AGAINST: Array<QueueEntry> } }
var topicQueues = {};

// Maps userId -> { topicId, stance, chatId, messageId, joinedAt }
var userQueueMap = {};

// Maps userId -> sessionId (managed in sync with debateManager)
var activeUserSessionMap = {};

function ensureTopicBucket(topicId) {
  var key = String(topicId);
  if (!topicQueues[key]) {
    topicQueues[key] = { FOR: [], AGAINST: [] };
  }
  return topicQueues[key];
}

function isUserInQueue(userId) {
  return Boolean(userQueueMap[String(userId)]);
}

function getUserQueueInfo(userId) {
  return userQueueMap[String(userId)] || null;
}

function isUserInActiveDebate(userId) {
  return Boolean(activeUserSessionMap[String(userId)]);
}

function setUserActiveSession(userId, sessionId) {
  activeUserSessionMap[String(userId)] = sessionId;
}

function clearUserActiveSession(userId) {
  delete activeUserSessionMap[String(userId)];
}

function getUserActiveSessionId(userId) {
  return activeUserSessionMap[String(userId)] || null;
}

function leaveQueue(userId) {
  var uid = String(userId);
  var entry = userQueueMap[uid];
  if (!entry) {
    return null;
  }

  var bucket = ensureTopicBucket(entry.topicId);
  var list = bucket[entry.stance];
  for (var i = 0; i < list.length; i++) {
    if (String(list[i].userId) === uid) {
      list.splice(i, 1);
      break;
    }
  }

  delete userQueueMap[uid];
  return entry;
}

/**
 * Atomically pairs the user with an opposite-stance opponent on the same topic,
 * or places them in the queue.
 */
function joinOrMatch(userId, chatId, topicId, stance, waitMessageId) {
  var uid = String(userId);

  if (isUserInActiveDebate(uid)) {
    return { status: 'ALREADY_IN_DEBATE' };
  }

  if (isUserInQueue(uid)) {
    return { status: 'ALREADY_IN_QUEUE', entry: userQueueMap[uid] };
  }

  var oppositeStance = stance === 'FOR' ? 'AGAINST' : 'FOR';
  var bucket = ensureTopicBucket(topicId);
  var oppositeList = bucket[oppositeStance];

  var currentEntry = {
    userId: Number(userId),
    chatId: Number(chatId),
    topicId: Number(topicId),
    stance: stance,
    waitMessageId: waitMessageId || null,
    joinedAt: Date.now()
  };

  var matchedIndex = -1;
  for (var i = 0; i < oppositeList.length; i++) {
    if (String(oppositeList[i].userId) !== uid) {
      matchedIndex = i;
      break;
    }
  }

  if (matchedIndex !== -1) {
    var opponent = oppositeList.splice(matchedIndex, 1)[0];
    delete userQueueMap[String(opponent.userId)];

    return {
      status: 'MATCHED',
      userFor: stance === 'FOR' ? currentEntry : opponent,
      userAgainst: stance === 'AGAINST' ? currentEntry : opponent
    };
  }

  bucket[stance].push(currentEntry);
  userQueueMap[uid] = currentEntry;

  return {
    status: 'QUEUED',
    entry: currentEntry
  };
}

/**
 * Finds the longest-waiting opponent across ALL topics (never matching self)
 * and pairs them immediately with the opposite stance on that opponent's topic.
 */
function findQuickMatch(userId, chatId) {
  var uid = String(userId);

  if (isUserInActiveDebate(uid)) {
    return { status: 'ALREADY_IN_DEBATE' };
  }

  if (isUserInQueue(uid)) {
    return { status: 'ALREADY_IN_QUEUE', entry: userQueueMap[uid] };
  }

  var bestOpponent = null;
  var topicKeys = Object.keys(topicQueues);

  for (var i = 0; i < topicKeys.length; i++) {
    var bucket = topicQueues[topicKeys[i]];
    var stances = ['FOR', 'AGAINST'];
    for (var s = 0; s < stances.length; s++) {
      var list = bucket[stances[s]];
      for (var j = 0; j < list.length; j++) {
        var candidate = list[j];
        if (String(candidate.userId) !== uid) {
          if (!bestOpponent || candidate.joinedAt < bestOpponent.joinedAt) {
            bestOpponent = candidate;
          }
        }
      }
    }
  }

  if (!bestOpponent) {
    return { status: 'NONE_WAITING' };
  }

  // Remove opponent from their bucket
  leaveQueue(bestOpponent.userId);

  var myStance = bestOpponent.stance === 'FOR' ? 'AGAINST' : 'FOR';
  var myEntry = {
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
}

function getTopicQueueCounts() {
  var counts = {};
  var keys = Object.keys(topicQueues);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var b = topicQueues[k];
    var forCnt = b.FOR.length;
    var againstCnt = b.AGAINST.length;
    if (forCnt + againstCnt > 0) {
      counts[k] = {
        FOR: forCnt,
        AGAINST: againstCnt,
        total: forCnt + againstCnt
      };
    }
  }
  return counts;
}

function getQueueStats() {
  return {
    totalWaiting: Object.keys(userQueueMap).length,
    activeDebaters: Object.keys(activeUserSessionMap).length
  };
}

module.exports = {
  isUserInQueue: isUserInQueue,
  getUserQueueInfo: getUserQueueInfo,
  isUserInActiveDebate: isUserInActiveDebate,
  setUserActiveSession: setUserActiveSession,
  clearUserActiveSession: clearUserActiveSession,
  getUserActiveSessionId: getUserActiveSessionId,
  leaveQueue: leaveQueue,
  joinOrMatch: joinOrMatch,
  findQuickMatch: findQuickMatch,
  getTopicQueueCounts: getTopicQueueCounts,
  getQueueStats: getQueueStats
};
