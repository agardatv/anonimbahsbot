'use strict';

// Basic profanity / insult list (Uzbek, Russian, English common slurs/profanity)
// Kept focused on clear abuse so normal debate words are never false-positived.
var TOXIC_PATTERNS = [
  /\b(ahmoq|tentak|jinni|eshak|hayvon|it|cho'chqa|harom|iflos|maraz|qallob|lanati)\b/i,
  /\b(suka|blya|blyat|nahuy|pizdec|pidar|gandon|mudak|debil|durak|urod)\b/i,
  /\b(fuck|shit|bitch|asshole|idiot|moron|stupid|retard)\b/i
];

var LINK_REGEX = /(https?:\/\/[^\s]+|www\.[^\s]+|t\.me\/[^\s]+|@[a-zA-Z0-9_]{4,})/i;

function escapeHtml(text) {
  if (typeof text !== 'string') {
    return '';
  }
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function containsLink(text) {
  return LINK_REGEX.test(text);
}

function containsProfanity(text) {
  for (var i = 0; i < TOXIC_PATTERNS.length; i++) {
    if (TOXIC_PATTERNS[i].test(text)) {
      return true;
    }
  }
  return false;
}

module.exports = {
  escapeHtml: escapeHtml,
  containsLink: containsLink,
  containsProfanity: containsProfanity
};
