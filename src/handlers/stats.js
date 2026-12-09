'use strict';

var config = require('../config');
var models = require('../database/models');
var moderation = require('../utils/moderation');
var ranks = require('../utils/ranks');

function formatUserDisplay(row) {
  if (row.username) {
    return '@' + moderation.escapeHtml(row.username);
  }
  return moderation.escapeHtml(row.first_name || 'Bahschi');
}

function sendDebateHistory(ctx, userId) {
  return models.getUserDebateHistory(userId, 5).then(function (rows) {
    if (!rows || rows.length === 0) {
      return ctx.reply('📜 Sizda hali yakunlangan bahslar tarixi mavjud emas.');
    }

    var lines = ['📜 <b>OXIRGI 5 TA BAHSINGIZ TARIXI</b>\n'];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var myRole = Number(r.user_for_id) === Number(userId) ? 'FOR' : 'AGAINST';
      var resultEmoji;
      if (r.winner === 'DRAW') {
        resultEmoji = '🤝 Durang';
      } else if (r.winner === myRole) {
        resultEmoji = '🏆 G\'alaba';
      } else {
        resultEmoji = '❌ Mag\'lubiyat';
      }

      var scores =
        r.for_score !== null && r.against_score !== null
          ? ' (👍 ' + r.for_score + ' — 👎 ' + r.against_score + ')'
          : '';

      lines.push(
        '<b>' + (i + 1) + '. ' + moderation.escapeHtml(r.topic_title) + '</b>\n' +
          '• Natija: ' + resultEmoji + scores + '\n' +
          '• Tomoningiz: ' + (myRole === 'FOR' ? '👍 FOR' : '👎 AGAINST') + '\n' +
          (r.verdict_summary ? '• Hakam: <i>' + moderation.escapeHtml(r.verdict_summary) + '</i>\n' : '')
      );
    }

    return ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  });
}

function registerStatsHandlers(bot) {
  bot.hears('📊 Mening statistikam', function (ctx) {
    var user = ctx.from;
    return models
      .registerOrGetUser(user.id, user.username, user.first_name)
      .then(function () {
        return models.getUserStats(user.id);
      })
      .then(function (stats) {
        if (!stats) {
          return ctx.reply('⚠️ Statistika topilmadi.');
        }

        var totalGames = stats.wins + stats.losses + stats.draws;
        var winRate = totalGames > 0 ? Math.round((stats.wins / totalGames) * 100) : 0;
        var rankTitle = ranks.getRankByElo(stats.elo_rating);

        var todayStr = new Date().toISOString().slice(0, 10);
        var dailyCount = stats.last_debate_date === todayStr ? (stats.daily_debates || 0) : 0;
        var questLine =
          dailyCount >= config.DAILY_QUEST_TARGET
            ? '✅ Bajarildi (+' + config.DAILY_QUEST_BONUS_ELO + ' ELO)'
            : dailyCount + '/' + config.DAILY_QUEST_TARGET + ' (mukofot: +' + config.DAILY_QUEST_BONUS_ELO + ' ELO)';

        var msg =
          '📊 <b>MENING STATISTIKAM</b>\n\n' +
          '🎖 <b>Unvon:</b> ' + rankTitle + '\n' +
          '🏅 <b>Umumiy o\'rin:</b> #' + stats.rank + '\n' +
          '⚡ <b>ELO Reyting:</b> <code>' + stats.elo_rating + '</code>\n' +
          '🎯 <b>Kunlik vazifa:</b> ' + questLine + '\n\n' +
          '⚔️ <b>Jami bahslar:</b> ' + totalGames + '\n' +
          '✅ <b>G\'alabalar:</b> ' + stats.wins + '\n' +
          '❌ <b>Mag\'lubiyatlar:</b> ' + stats.losses + '\n' +
          '🤝 <b>Duranglar:</b> ' + stats.draws + '\n' +
          '📈 <b>G\'alaba foizi:</b> ' + winRate + '%';

        return ctx.reply(msg, {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: '📜 Oxirgi bahslarim', callback_data: 'my_history' }]]
          }
        });
      });
  });

  bot.command('history', function (ctx) {
    return sendDebateHistory(ctx, ctx.from.id);
  });

  bot.action('my_history', function (ctx) {
    return ctx.answerCbQuery().then(function () {
      return sendDebateHistory(ctx, ctx.from.id);
    });
  });

  bot.hears('🏆 Reyting', function (ctx) {
    return models.getLeaderboard(10).then(function (rows) {
      if (!rows || rows.length === 0) {
        return ctx.reply('🏆 Reyting jadvali hozircha bo\'sh.');
      }

      var medals = ['🥇', '🥈', '🥉'];
      var lines = ['🏆 <b>TOP 10 BAHSSHI (ELO REYTING)</b>\n'];

      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var prefix = i < 3 ? medals[i] : '<b>' + (i + 1) + '.</b>';
        var title = ranks.getRankByElo(r.elo_rating);
        lines.push(
          prefix +
            ' ' +
            formatUserDisplay(r) +
            ' [' + title + '] — <code>' +
            r.elo_rating +
            ' ELO</code> (' +
            r.wins +
            'G/' +
            r.losses +
            'M/' +
            r.draws +
            'D)'
        );
      }

      return ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
    });
  });
}

module.exports = {
  registerStatsHandlers: registerStatsHandlers
};
