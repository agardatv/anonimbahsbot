'use strict';

var crypto = require('crypto');
var querystring = require('querystring');

var MAX_AUTH_AGE_SEC = 86400; // 24 hours replay-attack window

/**
 * Verifies Telegram Mini App initData using HMAC-SHA256,
 * constant-time comparison, and auth_date freshness check.
 */
function verifyTelegramInitData(initData, botToken) {
  if (!initData || !botToken) {
    return { valid: false, reason: 'MISSING_DATA' };
  }

  var parsed = querystring.parse(initData);
  var hash = parsed.hash;
  if (!hash || typeof hash !== 'string') {
    return { valid: false, reason: 'MISSING_HASH' };
  }

  // Prevent replay attacks with expired initData
  var authDate = Number(parsed.auth_date);
  var nowSec = Math.floor(Date.now() / 1000);
  if (!authDate || isNaN(authDate) || nowSec - authDate > MAX_AUTH_AGE_SEC) {
    return { valid: false, reason: 'EXPIRED_AUTH' };
  }

  var keys = Object.keys(parsed).filter(function (k) {
    return k !== 'hash';
  });
  keys.sort();

  var dataCheckParts = [];
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    dataCheckParts.push(key + '=' + parsed[key]);
  }
  var dataCheckString = dataCheckParts.join('\n');

  var secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  var computedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  var hashBuf = Buffer.from(hash, 'hex');
  var computedBuf = Buffer.from(computedHash, 'hex');
  if (
    hashBuf.length !== computedBuf.length ||
    !crypto.timingSafeEqual(hashBuf, computedBuf)
  ) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  var userObj = null;
  if (parsed.user) {
    try {
      userObj = JSON.parse(parsed.user);
    } catch (e) {
      return { valid: false, reason: 'INVALID_USER_JSON' };
    }
  }

  if (!userObj || !userObj.id) {
    return { valid: false, reason: 'MISSING_USER' };
  }

  return {
    valid: true,
    user: userObj,
    startParam: parsed.start_param || null
  };
}

module.exports = {
  verifyTelegramInitData: verifyTelegramInitData
};
