'use strict';

const config = require('../config');
const models = require('../database/models');
const moderation = require('../utils/moderation');
const ranks = require('../utils/ranks');

const formatUserDisplay = (row) =>
  row.username ? `@${moderation.escapeHtml(row.username)}` : moderation.escapeHtml(row.first_name || 'Bahschi');

const sendDebateHistory = async (ctx, userId) => {
  const rows = await models.getUserDebateHistory(userId, 5);
  if (!rows?.length) {
    return ctx.reply('📜 Sizda hali yakunlangan bahslar tarixi mavjud emas.');
  }

  const lines = ['📜 <b>OXIRGI 5 TA BAHSINGIZ TARIXI</b>\n'];
  rows.forEach((r, i) => {
    const myRole = Number(r.user_for_id) === Number(userId) ? 'FOR' : 'AGAINST';
    const resultEmoji =
      r.winner === 'DRAW'
        ? '🤝 Durang'
        : r.winner === myRole
        ? "🏆 G'alaba"
        : "❌ Mag'lubiyat";

    const scores =
      r.for_score !== null && r.against_score !== null
        ? ` (👍 ${r.for_score} — 👎 ${r.against_score})`
        : '';

    lines.push(
      `<b>${i + 1}. ${moderation.escapeHtml(r.topic_title)}</b>\n` +
        `• Natija: ${resultEmoji}${scores}\n` +
        `• Tomoningiz: ${myRole === 'FOR' ? '👍 FOR' : '👎 AGAINST'}\n` +
        (r.verdict_summary ? `• Hakam: <i>${moderation.escapeHtml(r.verdict_summary)}</i>\n` : '')
    );
  });

  return ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
};

const registerStatsHandlers = (bot) => {
  bot.hears('📊 Mening statistikam', async (ctx) => {
    const user = ctx.from;
    await models.registerOrGetUser(user.id, user.username, user.first_name);
    const stats = await models.getUserStats(user.id);

    if (!stats) {
      return ctx.reply('⚠️ Statistika topilmadi.');
    }

    const totalGames = stats.wins + stats.losses + stats.draws;
    const winRate = totalGames > 0 ? Math.round((stats.wins / totalGames) * 100) : 0;
    const rankTitle = ranks.getRankByElo(stats.elo_rating);

    const todayStr = new Date().toISOString().slice(0, 10);
    const dailyCount = stats.last_debate_date === todayStr ? (stats.daily_debates || 0) : 0;
    const questLine =
      dailyCount >= config.DAILY_QUEST_TARGET
        ? `✅ Bajarildi (+${config.DAILY_QUEST_BONUS_ELO} ELO)`
        : `${dailyCount}/${config.DAILY_QUEST_TARGET} (mukofot: +${config.DAILY_QUEST_BONUS_ELO} ELO)`;

    const msg =
      '📊 <b>MENING STATISTIKAM</b>\n\n' +
      `🎖 <b>Unvon:</b> ${rankTitle}\n` +
      `🏅 <b>Umumiy o'rin:</b> #${stats.rank}\n` +
      `⚡ <b>ELO Reyting:</b> <code>${stats.elo_rating}</code>\n` +
      `🎯 <b>Kunlik vazifa:</b> ${questLine}\n\n` +
      `⚔️ <b>Jami bahslar:</b> ${totalGames}\n` +
      `✅ <b>G'alabalar:</b> ${stats.wins}\n` +
      `❌ <b>Mag'lubiyatlar:</b> ${stats.losses}\n` +
      `🤝 <b>Duranglar:</b> ${stats.draws}\n` +
      `📈 <b>G'alaba foizi:</b> ${winRate}%`;

    return ctx.reply(msg, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '📜 Oxirgi bahslarim', callback_data: 'my_history' }]]
      }
    });
  });

  bot.command('history', (ctx) => sendDebateHistory(ctx, ctx.from.id));

  bot.action('my_history', async (ctx) => {
    await ctx.answerCbQuery();
    return sendDebateHistory(ctx, ctx.from.id);
  });

  bot.hears('🏆 Reyting', async (ctx) => {
    const rows = await models.getLeaderboard(10);
    if (!rows?.length) {
      return ctx.reply("🏆 Reyting jadvali hozircha bo'sh.");
    }

    const medals = ['🥇', '🥈', '🥉'];
    const lines = ['🏆 <b>TOP 10 BAHSSHI (ELO REYTING)</b>\n'];

    rows.forEach((r, i) => {
      const prefix = i < 3 ? medals[i] : `<b>${i + 1}.</b>`;
      const title = ranks.getRankByElo(r.elo_rating);
      lines.push(
        `${prefix} ${formatUserDisplay(r)} [${title}] — <code>${r.elo_rating} ELO</code> (${r.wins}G/${r.losses}M/${r.draws}D)`
      );
    });

    return ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  });
};

module.exports = {
  registerStatsHandlers
};
