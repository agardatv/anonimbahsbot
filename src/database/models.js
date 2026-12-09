'use strict';

var db = require('./db');
var config = require('../config');

function getTodayStr() {
  return new Date().toISOString().slice(0, 10);
}

function registerOrGetUser(userId, username, firstName) {
  var safeUsername = username ? String(username) : null;
  var safeFirstName = firstName ? String(firstName) : 'Bahschi';

  return db.get('SELECT * FROM users WHERE user_id = ?', [userId]).then(function (existing) {
    if (existing) {
      return db
        .run(
          'UPDATE users SET username = ?, first_name = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
          [safeUsername, safeFirstName, userId]
        )
        .then(function () {
          return db.get('SELECT * FROM users WHERE user_id = ?', [userId]);
        });
    }

    return db
      .run(
        'INSERT INTO users (user_id, username, first_name, wins, losses, draws, elo_rating) VALUES (?, ?, ?, 0, 0, 0, ?)',
        [userId, safeUsername, safeFirstName, config.STARTING_ELO]
      )
      .then(function () {
        return db.get('SELECT * FROM users WHERE user_id = ?', [userId]);
      });
  });
}

function getUserById(userId) {
  return db.get('SELECT * FROM users WHERE user_id = ?', [userId]);
}

function getUsersPaginated(limit, offset) {
  return db.all(
    'SELECT user_id, username, first_name, wins, losses, draws, elo_rating, is_banned ' +
      'FROM users ORDER BY elo_rating DESC, user_id ASC LIMIT ? OFFSET ?',
    [limit || 8, offset || 0]
  );
}

function getTotalUserCount() {
  return db.get('SELECT COUNT(*) AS cnt FROM users').then(function (r) {
    return r ? r.cnt : 0;
  });
}

function isUserBanned(userId) {
  return db
    .get('SELECT is_banned, ban_reason FROM users WHERE user_id = ?', [userId])
    .then(function (row) {
      if (!row || !row.is_banned) {
        return { banned: false, reason: null };
      }
      return { banned: true, reason: row.ban_reason || null };
    });
}

function banUser(userId, reason) {
  return db.run(
    'UPDATE users SET is_banned = 1, ban_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
    [reason || 'Qoidalarni buzganlik uchun', userId]
  );
}

function unbanUser(userId) {
  return db.run(
    'UPDATE users SET is_banned = 0, ban_reason = NULL, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
    [userId]
  );
}

function getBannedUsers(limit) {
  return db.all(
    'SELECT user_id, username, first_name, ban_reason FROM users WHERE is_banned = 1 ORDER BY updated_at DESC LIMIT ?',
    [limit || 20]
  );
}

function setUserElo(userId, newElo) {
  var safeElo = Math.max(0, Math.round(Number(newElo) || 0));
  return db.run(
    'UPDATE users SET elo_rating = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
    [safeElo, userId]
  );
}

function adjustUserElo(userId, delta) {
  var safeDelta = Math.round(Number(delta) || 0);
  return db
    .run(
      'UPDATE users SET elo_rating = MAX(0, elo_rating + ?), updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
      [safeDelta, userId]
    )
    .then(function () {
      return getUserStats(userId);
    });
}

function setUserFullStats(userId, wins, losses, draws, elo) {
  return db.run(
    'UPDATE users SET wins = ?, losses = ?, draws = ?, elo_rating = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
    [
      Math.max(0, Math.round(Number(wins) || 0)),
      Math.max(0, Math.round(Number(losses) || 0)),
      Math.max(0, Math.round(Number(draws) || 0)),
      Math.max(0, Math.round(Number(elo) || 0)),
      userId
    ]
  );
}

function getAllActiveUserIds() {
  return db.all('SELECT user_id FROM users WHERE is_banned = 0').then(function (rows) {
    var ids = [];
    for (var i = 0; i < rows.length; i++) {
      ids.push(rows[i].user_id);
    }
    return ids;
  });
}

function getUserStats(userId) {
  return db.get('SELECT * FROM users WHERE user_id = ?', [userId]).then(function (user) {
    if (!user) {
      return null;
    }
    return db
      .get(
        'SELECT COUNT(*) + 1 AS rank FROM users WHERE elo_rating > ? OR (elo_rating = ? AND wins > ?)',
        [user.elo_rating, user.elo_rating, user.wins]
      )
      .then(function (rankRow) {
        user.rank = rankRow ? rankRow.rank : 1;
        return user;
      });
  });
}

function getLeaderboard(limit) {
  var maxRows = limit || 10;
  return db.all(
    'SELECT user_id, username, first_name, wins, losses, draws, elo_rating ' +
      'FROM users ' +
      'WHERE is_banned = 0 ' +
      'ORDER BY elo_rating DESC, wins DESC, losses ASC ' +
      'LIMIT ?',
    [maxRows]
  );
}

/**
 * Updates user stats + daily quest progress.
 * Returns { questCompletedNow: boolean }
 */
function updateUserStatsAfterDebate(userId, outcome, eloDelta) {
  var winInc = outcome === 'WIN' ? 1 : 0;
  var lossInc = outcome === 'LOSS' ? 1 : 0;
  var drawInc = outcome === 'DRAW' ? 1 : 0;
  var today = getTodayStr();

  return db.get('SELECT daily_debates, last_debate_date FROM users WHERE user_id = ?', [userId]).then(function (row) {
    var prevCount = row && row.last_debate_date === today ? (row.daily_debates || 0) : 0;
    var nextCount = prevCount + 1;
    var questCompletedNow = nextCount === config.DAILY_QUEST_TARGET;
    var bonus = questCompletedNow ? config.DAILY_QUEST_BONUS_ELO : 0;

    return db
      .run(
        'UPDATE users ' +
          'SET wins = wins + ?, ' +
          '    losses = losses + ?, ' +
          '    draws = draws + ?, ' +
          '    elo_rating = MAX(0, elo_rating + ?), ' +
          '    daily_debates = ?, ' +
          '    last_debate_date = ?, ' +
          '    updated_at = CURRENT_TIMESTAMP ' +
          'WHERE user_id = ?',
        [winInc, lossInc, drawInc, eloDelta + bonus, nextCount, today, userId]
      )
      .then(function () {
        return { questCompletedNow: questCompletedNow, dailyCount: nextCount };
      });
  });
}

function saveGroupDebate(match, verdict) {
  return db.run(
    'INSERT OR REPLACE INTO group_debates ' +
      '(match_id, chat_id, topic_title, for_players_json, against_players_json, winner, for_score, against_score, verdict_summary, transcript_json) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      match.matchId,
      match.chatId,
      match.topic.title,
      JSON.stringify(match.forPlayers || []),
      JSON.stringify(match.againstPlayers || []),
      verdict.winner || null,
      typeof verdict.for_score === 'number' ? verdict.for_score : null,
      typeof verdict.against_score === 'number' ? verdict.against_score : null,
      verdict.verdict_summary || null,
      JSON.stringify(match.messages || [])
    ]
  );
}

function getActiveTopics() {
  return db.all('SELECT id, title, category FROM topics WHERE is_active = 1 ORDER BY id ASC');
}

function getAllTopics() {
  return db.all('SELECT id, title, category, is_active FROM topics ORDER BY id ASC');
}

function addTopic(title, category) {
  return db.run(
    'INSERT OR IGNORE INTO topics (title, category, is_active) VALUES (?, ?, 1)',
    [title, category || 'Admin']
  );
}

function updateTopicTitle(topicId, newTitle) {
  return db.run('UPDATE topics SET title = ? WHERE id = ?', [newTitle, topicId]);
}

function deleteTopic(topicId) {
  return db.run('DELETE FROM topics WHERE id = ?', [topicId]);
}

function toggleTopicActive(topicId) {
  return db
    .get('SELECT id, is_active FROM topics WHERE id = ?', [topicId])
    .then(function (row) {
      if (!row) {
        return null;
      }
      var nextState = row.is_active ? 0 : 1;
      return db
        .run('UPDATE topics SET is_active = ? WHERE id = ?', [nextState, topicId])
        .then(function () {
          return nextState;
        });
    });
}

function getTopicById(topicId) {
  return db.get('SELECT id, title, category, is_active FROM topics WHERE id = ?', [topicId]);
}

function createTopicSuggestion(userId, title) {
  return db.run(
    'INSERT INTO topic_suggestions (user_id, title) VALUES (?, ?)',
    [userId, title]
  );
}

function getPendingTopicSuggestions(limit) {
  return db.all(
    'SELECT id, user_id, title, created_at FROM topic_suggestions WHERE status = "PENDING" ORDER BY id ASC LIMIT ?',
    [limit || 20]
  );
}

function approveTopicSuggestion(suggestionId) {
  return db
    .get('SELECT * FROM topic_suggestions WHERE id = ? AND status = "PENDING"', [suggestionId])
    .then(function (sug) {
      if (!sug) {
        return null;
      }
      return db
        .run(
          'INSERT OR IGNORE INTO topics (title, category, is_active) VALUES (?, "Taklif", 1)',
          [sug.title]
        )
        .then(function () {
          return db.run('UPDATE topic_suggestions SET status = "APPROVED" WHERE id = ?', [suggestionId]);
        })
        .then(function () {
          return sug;
        });
    });
}

function rejectTopicSuggestion(suggestionId) {
  return db
    .get('SELECT * FROM topic_suggestions WHERE id = ? AND status = "PENDING"', [suggestionId])
    .then(function (sug) {
      if (!sug) {
        return null;
      }
      return db
        .run('UPDATE topic_suggestions SET status = "REJECTED" WHERE id = ?', [suggestionId])
        .then(function () {
          return sug;
        });
    });
}

function createDebateSession(session) {
  return db.run(
    'INSERT INTO debate_sessions ' +
      '(session_id, topic_id, topic_title, user_for_id, user_against_id, status, start_time, end_time) ' +
      'VALUES (?, ?, ?, ?, ?, "ACTIVE", ?, ?)',
    [
      session.sessionId,
      session.topic.id,
      session.topic.title,
      session.userForId,
      session.userAgainstId,
      session.startTime,
      session.endTime
    ]
  );
}

function completeDebateSession(sessionId, status, verdict, messages) {
  return db.run(
    'UPDATE debate_sessions ' +
      'SET status = ?, ' +
      '    winner = ?, ' +
      '    for_score = ?, ' +
      '    against_score = ?, ' +
      '    for_feedback = ?, ' +
      '    against_feedback = ?, ' +
      '    verdict_summary = ?, ' +
      '    transcript_json = ? ' +
      'WHERE session_id = ?',
    [
      status,
      verdict.winner || null,
      typeof verdict.for_score === 'number' ? verdict.for_score : null,
      typeof verdict.against_score === 'number' ? verdict.against_score : null,
      verdict.for_feedback || null,
      verdict.against_feedback || null,
      verdict.verdict_summary || null,
      JSON.stringify(messages || []),
      sessionId
    ]
  );
}

function getUserDebateHistory(userId, limit) {
  return db.all(
    'SELECT session_id, topic_title, user_for_id, user_against_id, status, winner, for_score, against_score, for_feedback, against_feedback, verdict_summary, created_at ' +
      'FROM debate_sessions ' +
      'WHERE (user_for_id = ? OR user_against_id = ?) AND status != "ACTIVE" AND status != "INTERRUPTED" ' +
      'ORDER BY created_at DESC ' +
      'LIMIT ?',
    [userId, userId, limit || 5]
  );
}

function getDebateSessionById(sessionId) {
  return db.get('SELECT * FROM debate_sessions WHERE session_id = ?', [sessionId]);
}

function createReport(sessionId, reporterId, reportedUserId, excerpt) {
  return db
    .run(
      'INSERT OR IGNORE INTO reports (session_id, reporter_id, reported_user_id, excerpt) VALUES (?, ?, ?, ?)',
      [sessionId, reporterId, reportedUserId, excerpt || '']
    )
    .then(function (res) {
      if (res.changes === 0) {
        return { created: false, id: null };
      }
      return { created: true, id: res.lastID };
    });
}

function getUserReportCount(reportedUserId) {
  return db
    .get('SELECT COUNT(*) AS cnt FROM reports WHERE reported_user_id = ?', [reportedUserId])
    .then(function (row) {
      return row ? row.cnt : 0;
    });
}

function getOpenReports(limit) {
  return db.all(
    'SELECT * FROM reports WHERE status = "OPEN" ORDER BY id ASC LIMIT ?',
    [limit || 20]
  );
}

function getReportById(reportId) {
  return db.get('SELECT * FROM reports WHERE id = ?', [reportId]);
}

function resolveReport(reportId, status) {
  return db.run('UPDATE reports SET status = ? WHERE id = ?', [status, reportId]);
}

function getAdminDashboardStats() {
  return Promise.all([
    db.get('SELECT COUNT(*) AS cnt FROM users'),
    db.get('SELECT COUNT(*) AS cnt FROM users WHERE is_banned = 1'),
    db.get('SELECT COUNT(*) AS cnt FROM debate_sessions WHERE status != "ACTIVE"'),
    db.get('SELECT COUNT(*) AS cnt FROM topics WHERE is_active = 1'),
    db.get('SELECT COUNT(*) AS cnt FROM topic_suggestions WHERE status = "PENDING"'),
    db.get('SELECT COUNT(*) AS cnt FROM reports WHERE status = "OPEN"'),
    db.get("SELECT COUNT(*) AS cnt FROM users WHERE created_at >= datetime('now', '-1 day')"),
    db.get("SELECT COUNT(*) AS cnt FROM debate_sessions WHERE status != 'ACTIVE' AND created_at >= datetime('now', '-1 day')")
  ]).then(function (results) {
    return {
      totalUsers: results[0] ? results[0].cnt : 0,
      bannedUsers: results[1] ? results[1].cnt : 0,
      totalDebates: results[2] ? results[2].cnt : 0,
      activeTopics: results[3] ? results[3].cnt : 0,
      pendingSuggestions: results[4] ? results[4].cnt : 0,
      openReports: results[5] ? results[5].cnt : 0,
      newUsers24h: results[6] ? results[6].cnt : 0,
      debates24h: results[7] ? results[7].cnt : 0
    };
  });
}

function getOrphanedActiveSessions() {
  return db.all('SELECT * FROM debate_sessions WHERE status = "ACTIVE"');
}

function markOrphanedSessionsClosed() {
  return db.run(
    'UPDATE debate_sessions SET status = "INTERRUPTED" WHERE status = "ACTIVE"'
  );
}

module.exports = {
  registerOrGetUser: registerOrGetUser,
  getUserById: getUserById,
  getUsersPaginated: getUsersPaginated,
  getTotalUserCount: getTotalUserCount,
  isUserBanned: isUserBanned,
  banUser: banUser,
  unbanUser: unbanUser,
  getBannedUsers: getBannedUsers,
  setUserElo: setUserElo,
  adjustUserElo: adjustUserElo,
  setUserFullStats: setUserFullStats,
  getAllActiveUserIds: getAllActiveUserIds,
  getUserStats: getUserStats,
  getLeaderboard: getLeaderboard,
  updateUserStatsAfterDebate: updateUserStatsAfterDebate,
  saveGroupDebate: saveGroupDebate,
  getActiveTopics: getActiveTopics,
  getAllTopics: getAllTopics,
  addTopic: addTopic,
  updateTopicTitle: updateTopicTitle,
  deleteTopic: deleteTopic,
  toggleTopicActive: toggleTopicActive,
  getTopicById: getTopicById,
  createTopicSuggestion: createTopicSuggestion,
  getPendingTopicSuggestions: getPendingTopicSuggestions,
  approveTopicSuggestion: approveTopicSuggestion,
  rejectTopicSuggestion: rejectTopicSuggestion,
  createDebateSession: createDebateSession,
  completeDebateSession: completeDebateSession,
  getUserDebateHistory: getUserDebateHistory,
  getDebateSessionById: getDebateSessionById,
  createReport: createReport,
  getUserReportCount: getUserReportCount,
  getOpenReports: getOpenReports,
  getReportById: getReportById,
  resolveReport: resolveReport,
  getAdminDashboardStats: getAdminDashboardStats,
  getOrphanedActiveSessions: getOrphanedActiveSessions,
  markOrphanedSessionsClosed: markOrphanedSessionsClosed
};
