'use strict';

var fs = require('fs');
var path = require('path');
var sqlite3 = require('sqlite3').verbose();
var config = require('../config');

var dbInstance = null;

function ensureDirectoryExists(filePath) {
  var dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function getDb() {
  if (!dbInstance) {
    var dbPath = path.resolve(config.DATABASE_URL);
    ensureDirectoryExists(dbPath);
    dbInstance = new sqlite3.Database(dbPath);
  }
  return dbInstance;
}

function run(sql, params) {
  var db = getDb();
  return new Promise(function (resolve, reject) {
    db.run(sql, params || [], function (err) {
      if (err) {
        return reject(err);
      }
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params) {
  var db = getDb();
  return new Promise(function (resolve, reject) {
    db.get(sql, params || [], function (err, row) {
      if (err) {
        return reject(err);
      }
      resolve(row || null);
    });
  });
}

function all(sql, params) {
  var db = getDb();
  return new Promise(function (resolve, reject) {
    db.all(sql, params || [], function (err, rows) {
      if (err) {
        return reject(err);
      }
      resolve(rows || []);
    });
  });
}

function ensureColumnExists(tableName, columnName, columnDef) {
  return all('PRAGMA table_info(' + tableName + ')').then(function (cols) {
    for (var i = 0; i < cols.length; i++) {
      if (cols[i].name === columnName) {
        return;
      }
    }
    return run('ALTER TABLE ' + tableName + ' ADD COLUMN ' + columnName + ' ' + columnDef);
  });
}

function initDatabase() {
  return run('PRAGMA journal_mode = WAL;')
    .then(function () {
      return run(
        'CREATE TABLE IF NOT EXISTS users (' +
          'user_id INTEGER PRIMARY KEY, ' +
          'username TEXT, ' +
          'first_name TEXT, ' +
          'wins INTEGER NOT NULL DEFAULT 0, ' +
          'losses INTEGER NOT NULL DEFAULT 0, ' +
          'draws INTEGER NOT NULL DEFAULT 0, ' +
          'elo_rating INTEGER NOT NULL DEFAULT 1000, ' +
          'is_banned INTEGER NOT NULL DEFAULT 0, ' +
          'ban_reason TEXT, ' +
          'daily_debates INTEGER NOT NULL DEFAULT 0, ' +
          'last_debate_date TEXT, ' +
          'created_at DATETIME DEFAULT CURRENT_TIMESTAMP, ' +
          'updated_at DATETIME DEFAULT CURRENT_TIMESTAMP' +
        ');'
      );
    })
    .then(function () {
      return ensureColumnExists('users', 'is_banned', 'INTEGER NOT NULL DEFAULT 0');
    })
    .then(function () {
      return ensureColumnExists('users', 'ban_reason', 'TEXT');
    })
    .then(function () {
      return ensureColumnExists('users', 'daily_debates', 'INTEGER NOT NULL DEFAULT 0');
    })
    .then(function () {
      return ensureColumnExists('users', 'last_debate_date', 'TEXT');
    })
    .then(function () {
      return run(
        'CREATE TABLE IF NOT EXISTS topics (' +
          'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
          'title TEXT NOT NULL UNIQUE, ' +
          'category TEXT NOT NULL DEFAULT "Umumiy", ' +
          'is_active INTEGER NOT NULL DEFAULT 1, ' +
          'created_at DATETIME DEFAULT CURRENT_TIMESTAMP' +
        ');'
      );
    })
    .then(function () {
      return run(
        'CREATE TABLE IF NOT EXISTS debate_sessions (' +
          'session_id TEXT PRIMARY KEY, ' +
          'topic_id INTEGER NOT NULL, ' +
          'topic_title TEXT NOT NULL, ' +
          'user_for_id INTEGER NOT NULL, ' +
          'user_against_id INTEGER NOT NULL, ' +
          'status TEXT NOT NULL DEFAULT "ACTIVE", ' +
          'winner TEXT, ' +
          'for_score REAL, ' +
          'against_score REAL, ' +
          'for_feedback TEXT, ' +
          'against_feedback TEXT, ' +
          'verdict_summary TEXT, ' +
          'transcript_json TEXT, ' +
          'start_time INTEGER NOT NULL, ' +
          'end_time INTEGER NOT NULL, ' +
          'created_at DATETIME DEFAULT CURRENT_TIMESTAMP' +
        ');'
      );
    })
    .then(function () {
      return run(
        'CREATE TABLE IF NOT EXISTS group_debates (' +
          'match_id TEXT PRIMARY KEY, ' +
          'chat_id INTEGER NOT NULL, ' +
          'topic_title TEXT NOT NULL, ' +
          'for_players_json TEXT, ' +
          'against_players_json TEXT, ' +
          'winner TEXT, ' +
          'for_score REAL, ' +
          'against_score REAL, ' +
          'verdict_summary TEXT, ' +
          'transcript_json TEXT, ' +
          'created_at DATETIME DEFAULT CURRENT_TIMESTAMP' +
        ');'
      );
    })
    .then(function () {
      return run(
        'CREATE TABLE IF NOT EXISTS topic_suggestions (' +
          'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
          'user_id INTEGER NOT NULL, ' +
          'title TEXT NOT NULL, ' +
          'status TEXT NOT NULL DEFAULT "PENDING", ' +
          'created_at DATETIME DEFAULT CURRENT_TIMESTAMP' +
        ');'
      );
    })
    .then(function () {
      return run(
        'CREATE TABLE IF NOT EXISTS reports (' +
          'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
          'session_id TEXT NOT NULL, ' +
          'reporter_id INTEGER NOT NULL, ' +
          'reported_user_id INTEGER NOT NULL, ' +
          'excerpt TEXT, ' +
          'status TEXT NOT NULL DEFAULT "OPEN", ' +
          'created_at DATETIME DEFAULT CURRENT_TIMESTAMP, ' +
          'UNIQUE(session_id, reporter_id)' +
        ');'
      );
    })
    .then(function () {
      return run(
        'CREATE TABLE IF NOT EXISTS settings (' +
          'key TEXT PRIMARY KEY, ' +
          'value TEXT NOT NULL' +
        ');'
      );
    });
}

function closeDatabase() {
  if (!dbInstance) {
    return Promise.resolve();
  }
  return new Promise(function (resolve, reject) {
    dbInstance.close(function (err) {
      dbInstance = null;
      if (err) {
        return reject(err);
      }
      resolve();
    });
  });
}

module.exports = {
  getDb: getDb,
  run: run,
  get: get,
  all: all,
  initDatabase: initDatabase,
  closeDatabase: closeDatabase
};
