'use strict';

const config = require('../config');

const sessionTimers = new Map();

const clearTimers = (sessionId) => {
  const entry = sessionTimers.get(sessionId);
  if (!entry) return;
  if (entry.warn60) clearTimeout(entry.warn60);
  if (entry.warn15) clearTimeout(entry.warn15);
  if (entry.endTimer) clearTimeout(entry.endTimer);
  sessionTimers.delete(sessionId);
};

const startTimers = (sessionId, callbacks, customDurationMs) => {
  clearTimers(sessionId);

  const totalMs = customDurationMs || config.DEBATE_DURATION_MS;
  const warn60Delay = Math.max(1000, totalMs - 60000);
  const warn15Delay = Math.max(1000, totalMs - 15000);

  const warn60 =
    totalMs > 70000
      ? setTimeout(() => callbacks.onWarning60s?.(), warn60Delay)
      : null;

  const warn15 =
    totalMs > 25000
      ? setTimeout(() => callbacks.onWarning15s?.(), warn15Delay)
      : null;

  const endTimer = setTimeout(() => {
    clearTimers(sessionId);
    callbacks.onEnd?.();
  }, totalMs);

  sessionTimers.set(sessionId, { warn60, warn15, endTimer });
};

const clearAllTimers = () => {
  for (const sessionId of sessionTimers.keys()) {
    clearTimers(sessionId);
  }
};

module.exports = {
  startTimers,
  clearTimers,
  clearAllTimers
};
