'use strict';

const db = require('./db');
const config = require('../config');

const getTodayStr = () => new Date().toISOString().slice(0, 10);

const usersCol = () => db.getCollection('users');
const topicsCol = () => db.getCollection('topics');
const sessionsCol = () => db.getCollection('debate_sessions');
const groupDebatesCol = () => db.getCollection('group_debates');
const suggestionsCol = () => db.getCollection('topic_suggestions');
const reportsCol = () => db.getCollection('reports');

const registerOrGetUser = async (userId, username, firstName) => {
  const uid = Number(userId);
  const safeUsername = username ? String(username) : null;
  const safeFirstName = firstName ? String(firstName) : 'Bahschi';
  const now = new Date();

  const user = await usersCol().findOneAndUpdate(
    { user_id: uid },
    {
      $set: {
        username: safeUsername,
        first_name: safeFirstName,
        updated_at: now
      },
      $setOnInsert: {
        user_id: uid,
        wins: 0,
        losses: 0,
        draws: 0,
        elo_rating: config.STARTING_ELO,
        is_banned: 0,
        ban_reason: null,
        daily_debates: 0,
        last_debate_date: null,
        created_at: now
      }
    },
    { upsert: true, returnDocument: 'after' }
  );

  return user;
};

const getUserById = (userId) => usersCol().findOne({ user_id: Number(userId) });

const getUsersPaginated = (limit = 8, offset = 0) =>
  usersCol()
    .find(
      {},
      {
        projection: {
          _id: 0,
          user_id: 1,
          username: 1,
          first_name: 1,
          wins: 1,
          losses: 1,
          draws: 1,
          elo_rating: 1,
          is_banned: 1
        }
      }
    )
    .sort({ elo_rating: -1, user_id: 1 })
    .skip(Number(offset) || 0)
    .limit(Number(limit) || 8)
    .toArray();

const getTotalUserCount = () => usersCol().countDocuments();

const isUserBanned = async (userId) => {
  const row = await usersCol().findOne(
    { user_id: Number(userId) },
    { projection: { is_banned: 1, ban_reason: 1 } }
  );
  if (!row?.is_banned) return { banned: false, reason: null };
  return { banned: true, reason: row.ban_reason || null };
};

const banUser = (userId, reason) =>
  usersCol().updateOne(
    { user_id: Number(userId) },
    {
      $set: {
        is_banned: 1,
        ban_reason: reason || 'Qoidalarni buzganlik uchun',
        updated_at: new Date()
      }
    }
  );

const unbanUser = (userId) =>
  usersCol().updateOne(
    { user_id: Number(userId) },
    {
      $set: {
        is_banned: 0,
        ban_reason: null,
        updated_at: new Date()
      }
    }
  );

const getBannedUsers = (limit = 20) =>
  usersCol()
    .find(
      { is_banned: 1 },
      { projection: { _id: 0, user_id: 1, username: 1, first_name: 1, ban_reason: 1 } }
    )
    .sort({ updated_at: -1 })
    .limit(Number(limit) || 20)
    .toArray();

const setUserElo = (userId, newElo) => {
  const safeElo = Math.max(0, Math.round(Number(newElo) || 0));
  return usersCol().updateOne(
    { user_id: Number(userId) },
    { $set: { elo_rating: safeElo, updated_at: new Date() } }
  );
};

const adjustUserElo = async (userId, delta) => {
  const uid = Number(userId);
  const safeDelta = Math.round(Number(delta) || 0);
  const user = await getUserById(uid);
  if (!user) return 0;

  const nextElo = Math.max(0, (Number(user.elo_rating) || 0) + safeDelta);
  await usersCol().updateOne(
    { user_id: uid },
    { $set: { elo_rating: nextElo, updated_at: new Date() } }
  );
  return nextElo;
};

const setUserFullStats = (userId, wins, losses, draws, elo) =>
  usersCol().updateOne(
    { user_id: Number(userId) },
    {
      $set: {
        wins: Math.max(0, Math.round(Number(wins) || 0)),
        losses: Math.max(0, Math.round(Number(losses) || 0)),
        draws: Math.max(0, Math.round(Number(draws) || 0)),
        elo_rating: Math.max(0, Math.round(Number(elo) || 0)),
        updated_at: new Date()
      }
    }
  );

const getAllActiveUserIds = async () => {
  const rows = await usersCol()
    .find({ is_banned: { $ne: 1 } }, { projection: { _id: 0, user_id: 1 } })
    .toArray();
  return rows.map((r) => r.user_id);
};

const getUserStats = async (userId) => {
  const uid = Number(userId);
  const user = await usersCol().findOne({ user_id: uid });
  if (!user) return null;

  const higherCount = await usersCol().countDocuments({
    $or: [
      { elo_rating: { $gt: user.elo_rating } },
      { elo_rating: user.elo_rating, wins: { $gt: user.wins } }
    ]
  });

  user.rank = higherCount + 1;
  return user;
};

const getLeaderboard = (limit = 10) =>
  usersCol()
    .find(
      { is_banned: { $ne: 1 } },
      {
        projection: {
          _id: 0,
          user_id: 1,
          username: 1,
          first_name: 1,
          wins: 1,
          losses: 1,
          draws: 1,
          elo_rating: 1
        }
      }
    )
    .sort({ elo_rating: -1, wins: -1, losses: 1 })
    .limit(Number(limit) || 10)
    .toArray();

const updateUserStatsAfterDebate = async (userId, outcome, eloDelta) => {
  const uid = Number(userId);
  const winInc = outcome === 'WIN' ? 1 : 0;
  const lossInc = outcome === 'LOSS' ? 1 : 0;
  const drawInc = outcome === 'DRAW' ? 1 : 0;
  const today = getTodayStr();

  const row = await usersCol().findOne(
    { user_id: uid },
    { projection: { elo_rating: 1, daily_debates: 1, last_debate_date: 1 } }
  );

  const prevCount = row?.last_debate_date === today ? row.daily_debates || 0 : 0;
  const nextCount = prevCount + 1;
  const questCompletedNow = nextCount === config.DAILY_QUEST_TARGET;
  const bonus = questCompletedNow ? config.DAILY_QUEST_BONUS_ELO : 0;
  const currentElo = row?.elo_rating ?? config.STARTING_ELO;
  const nextElo = Math.max(0, currentElo + eloDelta + bonus);

  await usersCol().updateOne(
    { user_id: uid },
    {
      $inc: { wins: winInc, losses: lossInc, draws: drawInc },
      $set: {
        elo_rating: nextElo,
        daily_debates: nextCount,
        last_debate_date: today,
        updated_at: new Date()
      }
    }
  );

  return { questCompletedNow, dailyCount: nextCount };
};

const saveGroupDebate = (match, verdict) =>
  groupDebatesCol().updateOne(
    { match_id: match.matchId },
    {
      $set: {
        match_id: match.matchId,
        chat_id: match.chatId,
        topic_title: match.topic.title,
        for_players: match.forPlayers || [],
        against_players: match.againstPlayers || [],
        winner: verdict.winner || null,
        for_score: typeof verdict.for_score === 'number' ? verdict.for_score : null,
        against_score: typeof verdict.against_score === 'number' ? verdict.against_score : null,
        verdict_summary: verdict.verdict_summary || null,
        transcript: match.messages || [],
        created_at: new Date()
      }
    },
    { upsert: true }
  );

const getActiveTopics = () =>
  topicsCol()
    .find({ is_active: 1 }, { projection: { _id: 0, id: 1, title: 1, category: 1 } })
    .sort({ id: 1 })
    .toArray();

const getAllTopics = () =>
  topicsCol()
    .find({}, { projection: { _id: 0, id: 1, title: 1, category: 1, is_active: 1 } })
    .sort({ id: 1 })
    .toArray();

const addTopic = async (title, category = 'Admin') => {
  const existing = await topicsCol().findOne({ title });
  if (existing) return { changes: 0 };

  const id = await db.getNextSequence('topics');
  try {
    await topicsCol().insertOne({
      id,
      title,
      category,
      is_active: 1,
      created_at: new Date()
    });
    return { changes: 1, lastID: id };
  } catch (err) {
    if (err?.code === 11000) return { changes: 0 };
    throw err;
  }
};

const updateTopicTitle = (topicId, newTitle) =>
  topicsCol().updateOne({ id: Number(topicId) }, { $set: { title: newTitle } });

const deleteTopic = (topicId) => topicsCol().deleteOne({ id: Number(topicId) });

const toggleTopicActive = async (topicId) => {
  const id = Number(topicId);
  const row = await topicsCol().findOne({ id }, { projection: { id: 1, is_active: 1 } });
  if (!row) return null;
  const nextState = row.is_active ? 0 : 1;
  await topicsCol().updateOne({ id }, { $set: { is_active: nextState } });
  return nextState;
};

const getTopicById = (topicId) =>
  topicsCol().findOne(
    { id: Number(topicId) },
    { projection: { _id: 0, id: 1, title: 1, category: 1, is_active: 1 } }
  );

const createTopicSuggestion = async (userId, title) => {
  const id = await db.getNextSequence('topic_suggestions');
  await suggestionsCol().insertOne({
    id,
    user_id: Number(userId),
    title,
    status: 'PENDING',
    created_at: new Date()
  });
  return { lastID: id };
};

const getPendingTopicSuggestions = (limit = 20) =>
  suggestionsCol()
    .find(
      { status: 'PENDING' },
      { projection: { _id: 0, id: 1, user_id: 1, title: 1, created_at: 1 } }
    )
    .sort({ id: 1 })
    .limit(Number(limit) || 20)
    .toArray();

const approveTopicSuggestion = async (suggestionId) => {
  const id = Number(suggestionId);
  const sug = await suggestionsCol().findOne({ id, status: 'PENDING' });
  if (!sug) return null;

  await addTopic(sug.title, 'Taklif');
  await suggestionsCol().updateOne({ id }, { $set: { status: 'APPROVED' } });
  return sug;
};

const rejectTopicSuggestion = async (suggestionId) => {
  const id = Number(suggestionId);
  const sug = await suggestionsCol().findOne({ id, status: 'PENDING' });
  if (!sug) return null;
  await suggestionsCol().updateOne({ id }, { $set: { status: 'REJECTED' } });
  return sug;
};

const createDebateSession = (session) =>
  sessionsCol().insertOne({
    session_id: session.sessionId,
    topic_id: session.topic.id,
    topic_title: session.topic.title,
    user_for_id: Number(session.userForId),
    user_against_id: Number(session.userAgainstId),
    status: 'ACTIVE',
    winner: null,
    for_score: null,
    against_score: null,
    for_feedback: null,
    against_feedback: null,
    verdict_summary: null,
    transcript_json: null,
    start_time: session.startTime,
    end_time: session.endTime,
    created_at: new Date()
  });

const completeDebateSession = (sessionId, status, verdict, messages) =>
  sessionsCol().updateOne(
    { session_id: sessionId },
    {
      $set: {
        status,
        winner: verdict.winner || null,
        for_score: typeof verdict.for_score === 'number' ? verdict.for_score : null,
        against_score: typeof verdict.against_score === 'number' ? verdict.against_score : null,
        for_feedback: verdict.for_feedback || null,
        against_feedback: verdict.against_feedback || null,
        verdict_summary: verdict.verdict_summary || null,
        transcript_json: JSON.stringify(messages || [])
      }
    }
  );

const getUserDebateHistory = (userId, limit = 5) => {
  const uid = Number(userId);
  return sessionsCol()
    .find(
      {
        $or: [{ user_for_id: uid }, { user_against_id: uid }],
        status: { $nin: ['ACTIVE', 'INTERRUPTED'] }
      },
      {
        projection: {
          _id: 0,
          session_id: 1,
          topic_title: 1,
          user_for_id: 1,
          user_against_id: 1,
          status: 1,
          winner: 1,
          for_score: 1,
          against_score: 1,
          for_feedback: 1,
          against_feedback: 1,
          verdict_summary: 1,
          created_at: 1
        }
      }
    )
    .sort({ created_at: -1 })
    .limit(Number(limit) || 5)
    .toArray();
};

const getDebateSessionById = (sessionId) =>
  sessionsCol().findOne({ session_id: sessionId }, { projection: { _id: 0 } });

const createReport = async (sessionId, reporterId, reportedUserId, excerpt) => {
  const repId = Number(reporterId);
  const existing = await reportsCol().findOne({ session_id: sessionId, reporter_id: repId });
  if (existing) return { created: false, id: null };

  const id = await db.getNextSequence('reports');
  try {
    await reportsCol().insertOne({
      id,
      session_id: sessionId,
      reporter_id: repId,
      reported_user_id: Number(reportedUserId),
      excerpt: excerpt || '',
      status: 'OPEN',
      created_at: new Date()
    });
    return { created: true, id };
  } catch (err) {
    if (err?.code === 11000) return { created: false, id: null };
    throw err;
  }
};

const getUserReportCount = (reportedUserId) =>
  reportsCol().countDocuments({ reported_user_id: Number(reportedUserId) });

const getOpenReports = (limit = 20) =>
  reportsCol()
    .find({ status: 'OPEN' }, { projection: { _id: 0 } })
    .sort({ id: 1 })
    .limit(Number(limit) || 20)
    .toArray();

const getReportById = (reportId) =>
  reportsCol().findOne({ id: Number(reportId) }, { projection: { _id: 0 } });

const resolveReport = (reportId, status) =>
  reportsCol().updateOne({ id: Number(reportId) }, { $set: { status } });

const getAdminDashboardStats = async () => {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const [
    totalUsers,
    bannedUsers,
    totalDebates,
    activeTopics,
    pendingSuggestions,
    openReports,
    newUsers24h,
    debates24h
  ] = await Promise.all([
    usersCol().countDocuments(),
    usersCol().countDocuments({ is_banned: 1 }),
    sessionsCol().countDocuments({ status: { $ne: 'ACTIVE' } }),
    topicsCol().countDocuments({ is_active: 1 }),
    suggestionsCol().countDocuments({ status: 'PENDING' }),
    reportsCol().countDocuments({ status: 'OPEN' }),
    usersCol().countDocuments({ created_at: { $gte: since24h } }),
    sessionsCol().countDocuments({ status: { $ne: 'ACTIVE' }, created_at: { $gte: since24h } })
  ]);

  return {
    totalUsers,
    bannedUsers,
    totalDebates,
    activeTopics,
    pendingSuggestions,
    openReports,
    newUsers24h,
    debates24h
  };
};

const getOrphanedActiveSessions = () =>
  sessionsCol()
    .find({ status: 'ACTIVE' }, { projection: { _id: 0 } })
    .toArray();

const markOrphanedSessionsClosed = () =>
  sessionsCol().updateMany({ status: 'ACTIVE' }, { $set: { status: 'INTERRUPTED' } });

module.exports = {
  registerOrGetUser,
  getUserById,
  getUsersPaginated,
  getTotalUserCount,
  isUserBanned,
  banUser,
  unbanUser,
  getBannedUsers,
  setUserElo,
  adjustUserElo,
  setUserFullStats,
  getAllActiveUserIds,
  getUserStats,
  getLeaderboard,
  updateUserStatsAfterDebate,
  saveGroupDebate,
  getActiveTopics,
  getAllTopics,
  addTopic,
  updateTopicTitle,
  deleteTopic,
  toggleTopicActive,
  getTopicById,
  createTopicSuggestion,
  getPendingTopicSuggestions,
  approveTopicSuggestion,
  rejectTopicSuggestion,
  createDebateSession,
  completeDebateSession,
  getUserDebateHistory,
  getDebateSessionById,
  createReport,
  getUserReportCount,
  getOpenReports,
  getReportById,
  resolveReport,
  getAdminDashboardStats,
  getOrphanedActiveSessions,
  markOrphanedSessionsClosed
};
