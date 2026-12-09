'use strict';

const TOXIC_PATTERNS = [
  // O'zbek tili qo'shimchali (ahmoqsan, ahmoqlar...), shuning uchun bu o'zaklar qo'shimchalari bilan ushlanadi
  /\b(ahmoq|tentak|eshak|jinni|iflos|qallob|lanati)[a-z'ʻ’]*/i,
  // Quyidagilar oddiy ma'noda ham ishlatiladi (hayvonlar, harom...), shuning uchun faqat butun so'z sifatida
  /\b(hayvon|cho'chqa|harom|maraz)\b/i,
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
