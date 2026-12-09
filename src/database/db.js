'use strict';

const { MongoClient } = require('mongodb');
const config = require('../config');

let clientInstance = null;
let dbInstance = null;

const getDb = () => {
  if (!dbInstance) {
    throw new Error('MongoDB ulanmagan. Avval initDatabase() ni chaqiring.');
  }
  return dbInstance;
};

const getCollection = (name) => getDb().collection(name);

const getNextSequence = async (sequenceName) => {
  const res = await getCollection('counters').findOneAndUpdate(
    { _id: sequenceName },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  return res?.seq ?? 1;
};

const initDatabase = async () => {
  if (dbInstance) return dbInstance;

  const uri = config.MONGODB_URI;
  if (!uri || (!uri.startsWith('mongodb://') && !uri.startsWith('mongodb+srv://'))) {
    throw new Error(
      "MONGODB_URI noto'g'ri yoki ko'rsatilmagan (masalan: mongodb://127.0.0.1:27017/anonim_bahs_arenasi)"
    );
  }

  clientInstance = new MongoClient(uri, {
    serverSelectionTimeoutMS: 10000
  });

  await clientInstance.connect();

  if (config.MONGODB_DB_NAME) {
    dbInstance = clientInstance.db(config.MONGODB_DB_NAME);
  } else {
    const parsedDb = clientInstance.db();
    dbInstance =
      parsedDb?.databaseName && parsedDb.databaseName !== 'test'
        ? parsedDb
        : clientInstance.db('anonim_bahs_arenasi');
  }

  // Ensure indexes
  await Promise.all([
    getCollection('users').createIndex({ user_id: 1 }, { unique: true }),
    getCollection('users').createIndex({ elo_rating: -1, wins: -1 }),
    getCollection('topics').createIndex({ id: 1 }, { unique: true }),
    getCollection('topics').createIndex({ title: 1 }, { unique: true }),
    getCollection('topics').createIndex({ is_active: 1 }),
    getCollection('debate_sessions').createIndex({ session_id: 1 }, { unique: true }),
    getCollection('debate_sessions').createIndex({ status: 1 }),
    getCollection('debate_sessions').createIndex({ user_for_id: 1 }),
    getCollection('debate_sessions').createIndex({ user_against_id: 1 }),
    getCollection('debate_sessions').createIndex({ created_at: -1 }),
    getCollection('group_debates').createIndex({ match_id: 1 }, { unique: true }),
    getCollection('group_debates').createIndex({ chat_id: 1 }),
    getCollection('topic_suggestions').createIndex({ id: 1 }, { unique: true }),
    getCollection('topic_suggestions').createIndex({ status: 1 }),
    getCollection('reports').createIndex({ id: 1 }, { unique: true }),
    getCollection('reports').createIndex({ session_id: 1, reporter_id: 1 }, { unique: true }),
    getCollection('reports').createIndex({ reported_user_id: 1 }),
    getCollection('reports').createIndex({ status: 1 }),
    getCollection('settings').createIndex({ key: 1 }, { unique: true })
  ]);

  return dbInstance;
};

const exportAllCollections = async () => {
  const names = [
    'users',
    'topics',
    'debate_sessions',
    'group_debates',
    'topic_suggestions',
    'reports',
    'settings'
  ];

  const entries = await Promise.all(
    names.map(async (name) => {
      const docs = await getCollection(name)
        .find({}, { projection: { _id: 0 } })
        .toArray();
      return [name, docs];
    })
  );

  return {
    exported_at: new Date().toISOString(),
    database: dbInstance?.databaseName || 'anonim_bahs_arenasi',
    collections: Object.fromEntries(entries)
  };
};

const closeDatabase = async () => {
  if (!clientInstance) return;
  const client = clientInstance;
  clientInstance = null;
  dbInstance = null;
  await client.close();
};

module.exports = {
  getDb,
  getCollection,
  getNextSequence,
  initDatabase,
  exportAllCollections,
  closeDatabase
};
