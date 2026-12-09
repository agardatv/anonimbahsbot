'use strict';

const fs = require('fs/promises');
const path = require('path');
const db = require('./db');
const models = require('./models');

const seedTopics = async (force = false) => {
  const topicsPath = path.join(__dirname, 'topics.json');
  const raw = await fs.readFile(topicsPath, 'utf8');
  const topics = JSON.parse(raw);

  const count = await db.getCollection('topics').countDocuments();
  if (!force && count > 0) {
    return { inserted: 0, skipped: true };
  }

  let inserted = 0;
  for (const topic of topics) {
    const res = await models.addTopic(topic.title, topic.category || 'Umumiy');
    if (res.changes > 0) {
      inserted += 1;
    }
  }

  return { inserted, skipped: false };
};

if (require.main === module) {
  (async () => {
    try {
      await db.initDatabase();
      const result = await seedTopics(true);
      console.log("Seed yakunlandi. Qo'shilgan mavzular soni:", result.inserted);
      await db.closeDatabase();
    } catch (err) {
      console.error('Seed xatoligi:', err);
      process.exit(1);
    }
  })();
}

module.exports = {
  seedTopics
};
