'use strict';

const config = require('../config');
const models = require('../database/models');
const groupMatchManager = require('../services/groupMatchManager');
const settingsManager = require('../services/settingsManager');
const moderation = require('../utils/moderation');

let cachedBotUsername = null;

const setBotUsername = (username) => {
  cachedBotUsername = username;
};

const formatTeamList = (players) => {
  if (!players?.length) return "<i>Hozircha hech kim yo'q</i>";
  return players.map((p, i) => `${i + 1}. ${moderation.escapeHtml(p.name)}`).join('\n');
};

const buildLobbyMessageText = (lobby) => {
  const s = settingsManager.getSettings();
  const ready = groupMatchManager.canStartLobby(lobby);
  const statusLine = ready
    ? '✅ <b>Jamoalar tayyor! "🚀 Bahsni boshlash" tugmasini bosing.</b>'
    : `⏳ <i>Har bir jamoada kamida ${s.minTeamSize} ta, ko'pi bilan ${s.maxTeamSize} ta o'yinchi bo'lishi kerak.</i>`;

  return (
    '🏟 <b>GURUH JAMOAVIY BAHSI (Mini App + Team Voice Chat)</b>\n\n' +
    `📌 <b>Mavzu:</b> ${moderation.escapeHtml(lobby.topic.title)}\n\n` +
    `👍 <b>FOR Jamoasi (${lobby.forPlayers.length}/${s.maxTeamSize}):</b>\n` +
    `${formatTeamList(lobby.forPlayers)}\n\n` +
    `👎 <b>AGAINST Jamoasi (${lobby.againstPlayers.length}/${s.maxTeamSize}):</b>\n` +
    `${formatTeamList(lobby.againstPlayers)}\n\n${statusLine}`
  );
};

const buildLobbyKeyboard = (lobby) => {
  const s = settingsManager.getSettings();
  const rows = [
    [
      {
        text: `👍 FOR (${lobby.forPlayers.length}/${s.maxTeamSize})`,
        callback_data: `grp_join_${lobby.lobbyId}_FOR`
      },
      {
        text: `👎 AGAINST (${lobby.againstPlayers.length}/${s.maxTeamSize})`,
        callback_data: `grp_join_${lobby.lobbyId}_AGAINST`
      }
    ]
  ];

  if (groupMatchManager.canStartLobby(lobby)) {
    rows.push([{ text: '🚀 Bahsni boshlash', callback_data: `grp_start_${lobby.lobbyId}` }]);
  } else if (config.DEV_MODE && lobby.forPlayers.length + lobby.againstPlayers.length > 0) {
    rows.push([
      { text: '⚡ Test uchun boshlash (Admin)', callback_data: `grp_forcestart_${lobby.lobbyId}` }
    ]);
  }

  rows.push([{ text: '❌ Bekor qilish', callback_data: `grp_cancel_${lobby.lobbyId}` }]);
  return { inline_keyboard: rows };
};

const launchMatchMessages = async (bot, ctx, match) => {
  const s = settingsManager.getSettings();
  const durationMin = Math.round(s.debateDurationSec / 60);
  const matchUrl = `${config.WEBAPP_URL}?matchId=${match.matchId}`;

  const allPlayers = [...match.forPlayers, ...match.againstPlayers];
  for (const p of allPlayers) {
    const teamLabel = groupMatchManager.getPlayerTeamInMatch(match, p.id);
    const dmText =
      '🎮 <b>Guruh bahsi boshlandi!</b>\n' +
      `📌 Mavzu: ${moderation.escapeHtml(match.topic.title)}\n` +
      `🎯 Jamoangiz: <b>${teamLabel === 'FOR' ? '👍 FOR' : '👎 AGAINST'}</b>`;

    if (config.IS_HTTPS_WEBAPP) {
      bot.telegram
        .sendMessage(p.id, dmText, {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: "🎮 Mini App'da o'ynash", web_app: { url: matchUrl } }]]
          }
        })
        .catch(() => {});
    } else {
      const localLink = `${matchUrl}&devUserId=${p.id}&devName=${encodeURIComponent(p.name || 'Bahschi')}`;
      bot.telegram
        .sendMessage(
          p.id,
          `${dmText}\n\n🔗 <b>Localhost test havolasi:</b>\n<code>${moderation.escapeHtml(localLink)}</code>`,
          { parse_mode: 'HTML' }
        )
        .catch(() => {});
    }
  }

  if (config.IS_HTTPS_WEBAPP) {
    const groupButtonUrl = cachedBotUsername
      ? `https://t.me/${cachedBotUsername}?startapp=match_${match.matchId}`
      : matchUrl;

    const groupText =
      `🚀 <b>GURUH BAHSI BOSHLANDI! (${durationMin} daqiqa)</b>\n\n` +
      `📌 <b>Mavzu:</b> ${moderation.escapeHtml(match.topic.title)}\n` +
      `👍 FOR: <b>${match.forPlayers.length}</b> kishi | 👎 AGAINST: <b>${match.againstPlayers.length}</b> kishi\n\n` +
      "🎙 Ishtirokchilar <b>Mini App</b> ga kiring — u yerda faqat o'z jamoangiz uchun yopiq ovozli chat (Voice Chat) va jonli bahs maydoni ochiq!";

    return ctx
      .editMessageText(groupText, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: "🎮 Mini App'da ochish", url: groupButtonUrl }]]
        }
      })
      .catch(() => {});
  }

  const localGroupText =
    `🚀 <b>GURUH BAHSI BOSHLANDI! (Localhost rejim, ${durationMin} daqiqa)</b>\n\n` +
    `📌 <b>Mavzu:</b> ${moderation.escapeHtml(match.topic.title)}\n` +
    `👍 FOR: <b>${match.forPlayers.length}</b> | 👎 AGAINST: <b>${match.againstPlayers.length}</b>\n\n` +
    '💻 Har bir ishtirokchiga shaxsiy chatda (DM) localhost havolasi yuborildi.\n' +
    `Brauzerda ochish uchun: <code>${moderation.escapeHtml(`${matchUrl}&devUserId=SIZNING_ID`)}</code>`;

  return ctx.editMessageText(localGroupText, { parse_mode: 'HTML' }).catch(() => {});
};

const registerGroupHandlers = (bot) => {
  bot.command(['newdebate', 'bahs'], async (ctx) => {
    if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') {
      return ctx.reply(
        'ℹ️ Bu buyruq faqat Telegram guruhlarida ishlaydi. 1v1 bahs uchun "⚔️ Bahsga qo\'shilish" tugmasini bosing.'
      );
    }

    const existingLobby = groupMatchManager.hasActiveLobbyInChat(ctx.chat.id);
    if (existingLobby) {
      return ctx.reply(
        '⏳ Bu guruhda allaqachon faol bahs lobbisi ochiq! Avval uni boshlang yoki bekor qiling.'
      );
    }

    const topics = await models.getActiveTopics();
    if (!topics?.length) {
      return ctx.reply('⚠️ Faol mavzular topilmadi.');
    }

    const randomTopic = topics[Math.floor(Math.random() * topics.length)];
    const lobby = groupMatchManager.createLobby(ctx.chat.id, ctx.from.id, randomTopic);

    const sentMsg = await ctx.reply(buildLobbyMessageText(lobby), {
      parse_mode: 'HTML',
      reply_markup: buildLobbyKeyboard(lobby)
    });
    lobby.messageId = sentMsg.message_id;
  });

  bot.action(/^grp_join_([a-f0-9]+)_(FOR|AGAINST)$/, async (ctx) => {
    const lobbyId = ctx.match[1];
    const team = ctx.match[2];
    const s = settingsManager.getSettings();

    const res = groupMatchManager.joinLobbyTeam(lobbyId, ctx.from, team);
    if (!res.ok) {
      if (res.reason === 'LOBBY_NOT_FOUND') {
        return ctx.answerCbQuery('Bu bahs lobbisi allaqachon yopilgan.', { show_alert: true });
      }
      if (res.reason === 'TEAM_FULL') {
        return ctx.answerCbQuery(`Bu jamoa to'lgan (maksimal ${s.maxTeamSize} kishi)!`, {
          show_alert: true
        });
      }
      return ctx.answerCbQuery('Xatolik yuz berdi.');
    }

    const toast = res.action === 'LEFT' ? 'Jamoani tark etdingiz' : `${team} jamoasiga qo'shildingiz!`;
    await ctx.answerCbQuery(toast);
    return ctx
      .editMessageText(buildLobbyMessageText(res.lobby), {
        parse_mode: 'HTML',
        reply_markup: buildLobbyKeyboard(res.lobby)
      })
      .catch(() => {});
  });

  bot.action(/^grp_cancel_([a-f0-9]+)$/, async (ctx) => {
    const lobbyId = ctx.match[1];
    const lobby = groupMatchManager.getLobby(lobbyId);
    if (!lobby) {
      return ctx.answerCbQuery('Lobbi topilmadi.', { show_alert: true });
    }

    if (Number(ctx.from.id) !== lobby.creatorId && !settingsManager.isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Faqat bahs yaratuvchisi yoki admin bekor qila oladi.', {
        show_alert: true
      });
    }

    groupMatchManager.deleteLobby(lobbyId);
    await ctx.answerCbQuery('Bekor qilindi');
    return ctx.editMessageText('❌ Guruh bahsi bekor qilindi.').catch(() => {});
  });

  bot.action(/^grp_start_([a-f0-9]+)$/, async (ctx) => {
    const lobbyId = ctx.match[1];
    const s = settingsManager.getSettings();
    const res = groupMatchManager.startGroupMatch(bot, lobbyId, false);
    if (!res.ok) {
      if (res.reason === 'INVALID_TEAM_SIZES') {
        return ctx.answerCbQuery(
          `Har ikkala jamoada kamida ${s.minTeamSize} ta va ko'pi bilan ${s.maxTeamSize} ta o'yinchi bo'lishi kerak!`,
          { show_alert: true }
        );
      }
      return ctx.answerCbQuery("Bahsni boshlab bo'lmadi.", { show_alert: true });
    }

    await ctx.answerCbQuery('🚀 Bahs boshlandi!');
    return launchMatchMessages(bot, ctx, res.match);
  });

  bot.action(/^grp_forcestart_([a-f0-9]+)$/, async (ctx) => {
    if (!settingsManager.isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Faqat admin test-start qila oladi!', { show_alert: true });
    }
    const lobbyId = ctx.match[1];
    const res = groupMatchManager.startGroupMatch(bot, lobbyId, true);
    if (!res.ok) {
      return ctx.answerCbQuery("Bahsni boshlab bo'lmadi.", { show_alert: true });
    }

    await ctx.answerCbQuery('⚡ Test rejimida boshlandi!');
    return launchMatchMessages(bot, ctx, res.match);
  });
};

module.exports = {
  registerGroupHandlers,
  setBotUsername
};
