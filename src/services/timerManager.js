'use strict';

var config = require('../config');

// Maps sessionId -> { warn60, warn15, endTimer }
var sessionTimers = {};

function startTimers(sessionId, callbacks, customDurationMs) {
  clearTimers(sessionId);

  var totalMs = customDurationMs || config.DEBATE_DURATION_MS;
  var warn60Delay = Math.max(1000, totalMs - 60000);
  var warn15Delay = Math.max(1000, totalMs - 15000);

  var warn60 = null;
  if (totalMs > 70000) {
    warn60 = setTimeout(function () {
      if (typeof callbacks.onWarning60s === 'function') {
        callbacks.onWarning60s();
      }
    }, warn60Delay);
  }

  var warn15 = null;
  if (totalMs > 25000) {
    warn15 = setTimeout(function () {
      if (typeof callbacks.onWarning15s === 'function') {
        callbacks.onWarning15s();
      }
    }, warn15Delay);
  }

  var endTimer = setTimeout(function () {
    clearTimers(sessionId);
    if (typeof callbacks.onEnd === 'function') {
      callbacks.onEnd();
    }
  }, totalMs);

  sessionTimers[sessionId] = {
    warn60: warn60,
    warn15: warn15,
    endTimer: endTimer
  };
}

function clearTimers(sessionId) {
  var entry = sessionTimers[sessionId];
  if (!entry) {
    return;
  }
  if (entry.warn60) {
    clearTimeout(entry.warn60);
  }
  if (entry.warn15) {
    clearTimeout(entry.warn15);
  }
  if (entry.endTimer) {
    clearTimeout(entry.endTimer);
  }
  delete sessionTimers[sessionId];
}

function clearAllTimers() {
  var ids = Object.keys(sessionTimers);
  for (var i = 0; i < ids.length; i++) {
    clearTimers(ids[i]);
  }
}

module.exports = {
  startTimers: startTimers,
  clearTimers: clearTimers,
  clearAllTimers: clearAllTimers
};
