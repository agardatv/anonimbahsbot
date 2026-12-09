'use strict';

var fs = require('fs');
var path = require('path');
var db = require('./db');

function seedTopics(force) {
  var topicsPath = path.join(__dirname, 'topics.json');
  var raw = fs.readFileSync(topicsPath, 'utf8');
  var topics = JSON.parse(raw);

  return db.get('SELECT COUNT(*) AS cnt FROM topics').then(function (row) {
    if (!force && row && row.cnt > 0) {
      return { inserted: 0, skipped: true };
    }

    var inserted = 0;
    var chain = Promise.resolve();

    topics.forEach(function (topic) {
      chain = chain.then(function () {
        return db
          .run(
            'INSERT OR IGNORE INTO topics (title, category, is_active) VALUES (?, ?, 1)',
            [topic.title, topic.category || 'Umumiy']
          )
          .then(function (res) {
            if (res.changes > 0) {
              inserted += 1;
            }
          });
      });
    });

    return chain.then(function () {
      return { inserted: inserted, skipped: false };
    });
  });
}

if (require.main === module) {
  db.initDatabase()
    .then(function () {
      return seedTopics(true);
    })
    .then(function (result) {
      console.log('Seed yakunlandi. Qo\'shilgan mavzular soni:', result.inserted);
      return db.closeDatabase();
    })
    .catch(function (err) {
      console.error('Seed xatoligi:', err);
      process.exit(1);
    });
}

module.exports = {
  seedTopics: seedTopics
};
