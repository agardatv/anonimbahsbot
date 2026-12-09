'use strict';

const crypto = require('crypto');

const MAX_AUTH_AGE_SEC = 86400; // 24 hours replay-attack window

/**
 * Verifies Telegram Mini App initData using HMAC-SHA256,
 * constant-time comparison, and auth_date freshness check.
 */
const verifyTelegramInitData = (initData, botToken) => {
  if (!initData || !botToken) {
    return { valid: false, reason: 'MISSING_DATA' };
  }

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) {
    return { valid: false, reason: 'MISSING_HASH' };
  }

  const authDate = Number(params.get('auth_date'));
  const nowSec = Math.floor(Date.now() / 1000);
  if (!authDate || Number.isNaN(authDate) || nowSec - authDate > MAX_AUTH_AGE_SEC) {
    return { valid: false, reason: 'EXPIRED_AUTH' };
  }

  const entries = [];
  for (const [key, value] of params.entries()) {
    if (key !== 'hash') {
      entries.push([key, value]);
    }
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));

  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const computedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const hashBuf = Buffer.from(hash, 'hex');
  const computedBuf = Buffer.from(computedHash, 'hex');
  if (
    hashBuf.length !== computedBuf.length ||
    !crypto.timingSafeEqual(hashBuf, computedBuf)
  ) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  let userObj = null;
  const rawUser = params.get('user');
  if (rawUser) {
    try {
      userObj = JSON.parse(rawUser);
    } catch {
      return { valid: false, reason: 'INVALID_USER_JSON' };
    }
  }

  if (!userObj?.id) {
    return { valid: false, reason: 'MISSING_USER' };
  }

  return {
    valid: true,
    user: userObj,
    startParam: params.get('start_param') || null
  };
};

module.exports = {
  verifyTelegramInitData
};
