'use strict';

var config = require('../config');
var models = require('../database/models');
var groupMatchManager = require('../services/groupMatchManager');
var settingsManager = require('../services/settingsManager');
var moderation = require('../utils/moderation');

var cachedBotUsername = null;

function setBotUsername(username) {
  cachedBotUsername = username;
}

function formatTeamList(players) {
  if (!players || players.length === 0) {
    return '<i>Hozircha hech kim yo\'q</i>';
  }
  var names = [];
  for (var i = 0; i < players.length; i++) {
    names.push((i + 1) + '. ' + moderation.escapeHtml(players[i].name));
  }
  return names.join('\n');
}

function buildLobbyMessageText(lobby) {
  var s = settingsManager.getSettings();
  var ready = groupMatchManager.canStartLobby(lobby);
  var statusLine = ready
    ? '✅ <b>Jamoalar tayyor! "🚀 Bahsni boshlash" tugmasini bosing.</b>'
    : '⏳ <i>Har bir jamoada kamida ' +
      s.minTeamSize +
      ' ta, ko\'pi bilan ' +
      s.maxTeamSize +
      ' ta o\'yinchi bo\'lishi kerak.</i>';

  return (
    '🏟 <b>GURUH JAMOAVIY BAHSI (Mini App + Team Voice Chat)</b>\n\n' +
    '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(lobby.topic.title) + '\n\n' +
    '👍 <b>FOR Jamoasi (' + lobby.forPlayers.length + '/' + s.maxTeamSize + '):</b>\n' +
    formatTeamList(lobby.forPlayers) + '\n\n' +
    '👎 <b>AGAINST Jamoasi (' + lobby.againstPlayers.length + '/' + s.maxTeamSize + '):</b>\n' +
    formatTeamList(lobby.againstPlayers) + '\n\n' +
    statusLine
  );
}

function buildLobbyKeyboard(lobby) {
  var s = settingsManager.getSettings();
  var rows = [
    [
      {
        text: '👍 FOR (' + lobby.forPlayers.length + '/' + s.maxTeamSize + ')',
        callback_data: 'grp_join_' + lobby.lobbyId + '_FOR'
      },
      {
        text: '👎 AGAINST (' + lobby.againstPlayers.length + '/' + s.maxTeamSize + ')',
        callback_data: 'grp_join_' + lobby.lobbyId + '_AGAINST'
      }
    ]
  ];

  if (groupMatchManager.canStartLobby(lobby)) {
    rows.push([
      { text: '🚀 Bahsni boshlash', callback_data: 'grp_start_' + lobby.lobbyId }
    ]);
  } else if (config.DEV_MODE && lobby.forPlayers.length + lobby.againstPlayers.length > 0) {
    rows.push([
      { text: '⚡ Test uchun boshlash (Admin)', callback_data: 'grp_forcestart_' + lobby.lobbyId }
    ]);
  }

  rows.push([
    { text: '❌ Bekor qilish', callback_data: 'grp_cancel_' + lobby.lobbyId }
  ]);

  return { inline_keyboard: rows };
}

function launchMatchMessages(bot, ctx, match) {
  var s = settingsManager.getSettings();
  var durationMin = Math.round(s.debateDurationSec / 60);
  var matchUrl = config.WEBAPP_URL + '?matchId=' + match.matchId;

  // Send direct link or Telegram web_app button to each participant in DM
  var allPlayers = match.forPlayers.concat(match.againstPlayers);
  for (var i = 0; i < allPlayers.length; i++) {
    var p = allPlayers[i];
    var teamLabel = groupMatchManager.getPlayerTeamInMatch(match, p.id);
    var dmText =
      '🎮 <b>Guruh bahsi boshlandi!</b>\n' +
      '📌 Mavzu: ' + moderation.escapeHtml(match.topic.title) + '\n' +
      '🎯 Jamoangiz: <b>' + (teamLabel === 'FOR' ? '👍 FOR' : '👎 AGAINST') + '</b>';

    if (config.IS_HTTPS_WEBAPP) {
      bot.telegram
        .sendMessage(p.id, dmText, {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: '🎮 Mini App\'da o\'ynash', web_app: { url: matchUrl } }]]
          }
        })
        .catch(function () {});
    } else {
      var localLink =
        matchUrl +
        '&devUserId=' +
        p.id +
        '&devName=' +
        encodeURIComponent(p.name || 'Bahschi');
      bot.telegram
        .sendMessage(
          p.id,
          dmText + '\n\n🔗 <b>Localhost test havolasi:</b>\n<code>' + moderation.escapeHtml(localLink) + '</code>',
          { parse_mode: 'HTML' }
        )
        .catch(function () {});
    }
  }

  if (config.IS_HTTPS_WEBAPP) {
    var groupButtonUrl = cachedBotUsername
      ? 'https://t.me/' + cachedBotUsername + '?startapp=match_' + match.matchId
      : matchUrl;

    var groupText =
      '🚀 <b>GURUH BAHSI BOSHLANDI! (' + durationMin + ' daqiqa)</b>\n\n' +
      '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(match.topic.title) + '\n' +
      '👍 FOR: <b>' + match.forPlayers.length + '</b> kishi | 👎 AGAINST: <b>' + match.againstPlayers.length + '</b> kishi\n\n' +
      '🎙 Ishtirokchilar <b>Mini App</b> ga kiring — u yerda faqat o\'z jamoangiz uchun yopiq ovozli chat (Voice Chat) va jonli bahs maydoni ochiq!';

    return ctx
      .editMessageText(groupText, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '🎮 Mini App\'da ochish', url: groupButtonUrl }]]
        }
      })
      .catch(function () {});
  }

  // Localhost mode group message
  var localGroupText =
    '🚀 <b>GURUH BAHSI BOSHLANDI! (Localhost rejim, ' + durationMin + ' daqiqa)</b>\n\n' +
    '📌 <b>Mavzu:</b> ' + moderation.escapeHtml(match.topic.title) + '\n' +
    '👍 FOR: <b>' + match.forPlayers.length + '</b> | 👎 AGAINST: <b>' + match.againstPlayers.length + '</b>\n\n' +
    '💻 Har bir ishtirokchiga shaxsiy chatda (DM) localhost havolasi yuborildi.\n' +
    'Brauzerda ochish uchun: <code>' + moderation.escapeHtml(matchUrl + '&devUserId=SIZNING_ID') + '</code>';

  return ctx
    .editMessageText(localGroupText, { parse_mode: 'HTML' })
    .catch(function () {});
}

function registerGroupHandlers(bot) {
  bot.command(['newdebate', 'bahs'], function (ctx) {
    if (!ctx.chat || (ctx.chat.type !== 'group' && ctx.chat.type !== 'supergroup')) {
      return ctx.reply('ℹ️ Bu buyruq faqat Telegram guruhlarida ishlaydi. 1v1 bahs uchun "⚔️ Bahsga qo\'shilish" tugmasini bosing.');
    }

    var existingLobby = groupMatchManager.hasActiveLobbyInChat(ctx.chat.id);
    if (existingLobby) {
      return ctx.reply(
        '⏳ Bu guruhda allaqachon faol bahs lobbisi ochiq! Avval uni boshlang yoki bekor qiling.'
      );
    }

    return models.getActiveTopics().then(function (topics) {
      if (!topics || topics.length === 0) {
        return ctx.reply('⚠️ Faol mavzular topilmadi.');
      }

      var randomTopic = topics[Math.floor(Math.random() * topics.length)];
      var lobby = groupMatchManager.createLobby(ctx.chat.id, ctx.from.id, randomTopic);

      return ctx
        .reply(buildLobbyMessageText(lobby), {
          parse_mode: 'HTML',
          reply_markup: buildLobbyKeyboard(lobby)
        })
        .then(function (sentMsg) {
          lobby.messageId = sentMsg.message_id;
        });
    });
  });

  bot.action(/^grp_join_([a-f0-9]+)_(FOR|AGAINST)$/, function (ctx) {
    var lobbyId = ctx.match[1];
    var team = ctx.match[2];
    var s = settingsManager.getSettings();

    var res = groupMatchManager.joinLobbyTeam(lobbyId, ctx.from, team);
    if (!res.ok) {
      if (res.reason === 'LOBBY_NOT_FOUND') {
        return ctx.answerCbQuery('Bu bahs lobbisi allaqachon yopilgan.', { show_alert: true });
      }
      if (res.reason === 'TEAM_FULL') {
        return ctx.answerCbQuery(
          'Bu jamoa to\'lgan (maksimal ' + s.maxTeamSize + ' kishi)!',
          { show_alert: true }
        );
      }
      return ctx.answerCbQuery('Xatolik yuz berdi.');
    }

    var toast = res.action === 'LEFT' ? 'Jamoani tark etdingiz' : team + ' jamoasiga qo\'shildingiz!';
    return ctx.answerCbQuery(toast).then(function () {
      return ctx
        .editMessageText(buildLobbyMessageText(res.lobby), {
          parse_mode: 'HTML',
          reply_markup: buildLobbyKeyboard(res.lobby)
        })
        .catch(function () {});
    });
  });

  bot.action(/^grp_cancel_([a-f0-9]+)$/, function (ctx) {
    var lobbyId = ctx.match[1];
    var lobby = groupMatchManager.getLobby(lobbyId);
    if (!lobby) {
      return ctx.answerCbQuery('Lobbi topilmadi.', { show_alert: true });
    }

    if (Number(ctx.from.id) !== lobby.creatorId && !settingsManager.isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Faqat bahs yaratuvchisi yoki admin bekor qila oladi.', { show_alert: true });
    }

    groupMatchManager.deleteLobby(lobbyId);
    return ctx.answerCbQuery('Bekor qilindi').then(function () {
      return ctx.editMessageText('❌ Guruh bahsi bekor qilindi.').catch(function () {});
    });
  });

  bot.action(/^grp_start_([a-f0-9]+)$/, function (ctx) {
    var lobbyId = ctx.match[1];
    var s = settingsManager.getSettings();
    var res = groupMatchManager.startGroupMatch(bot, lobbyId, false);
    if (!res.ok) {
      if (res.reason === 'INVALID_TEAM_SIZES') {
        return ctx.answerCbQuery(
          'Har ikkala jamoada kamida ' + s.minTeamSize + ' ta va ko\'pi bilan ' + s.maxTeamSize + ' ta o\'yinchi bo\'lishi kerak!',
          { show_alert: true }
        );
      }
      return ctx.answerCbQuery('Bahsni boshlab bo\'lmadi.', { show_alert: true });
    }

    return ctx.answerCbQuery('🚀 Bahs boshlandi!').then(function () {
      return launchMatchMessages(bot, ctx, res.match);
    });
  });

  bot.action(/^grp_forcestart_([a-f0-9]+)$/, function (ctx) {
    if (!settingsManager.isAdmin(ctx.from.id)) {
      return ctx.answerCbQuery('Faqat admin test-start qila oladi!', { show_alert: true });
    }
    var lobbyId = ctx.match[1];
    var res = groupMatchManager.startGroupMatch(bot, lobbyId, true);
    if (!res.ok) {
      return ctx.answerCbQuery('Bahsni boshlab bo\'lmadi.', { show_alert: true });
    }

    return ctx.answerCbQuery('⚡ Test rejimida boshlandi!').then(function () {
      return launchMatchMessages(bot, ctx, res.match);
    });
  });
}

module.exports = {
  registerGroupHandlers: registerGroupHandlers,
  setBotUsername: setBotUsername
};
