'use strict';

function getRankByElo(elo) {
  var score = Number(elo) || 0;
  if (score >= 1600) {
    return '🏆 Afsonaviy Hakam';
  }
  if (score >= 1400) {
    return '👑 Arena Chempioni';
  }
  if (score >= 1200) {
    return '🔥 Notiq';
  }
  if (score >= 1050) {
    return '🧠 Mantiq ustasi';
  }
  if (score >= 950) {
    return '🎙 Yangi bahschi';
  }
  return '🌱 Boshlang\'ich';
}

module.exports = {
  getRankByElo: getRankByElo
};
