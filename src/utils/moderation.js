'use strict';

const TOXIC_PATTERNS = [
  /\b(ahmoq|tentak|jinni|eshak|hayvon|it|cho'chqa|harom|iflos|maraz|qallob|lanati)\b/i,
  /\b(suka|blya|blyat|nahuy|pizdec|pidar|gandon|mudak|debil|durak|urod)\b/i,
  /\b(fuck|shit|bitch|asshole|idiot|moron|stupid|retard)\b/i
];

const LINK_REGEX = /(https?:\/\/[^\s]+|www\.[^\s]+|t\.me\/[^\s]+|@[a-zA-Z0-9_]{4,})/i;

const escapeHtml = (text) => {
  if (typeof text !== 'string') return '';
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
};

const containsLink = (text) => LINK_REGEX.test(text);

const containsProfanity = (text) => TOXIC_PATTERNS.some((re) => re.test(text));

module.exports = {
  escapeHtml,
  containsLink,
  containsProfanity
};
