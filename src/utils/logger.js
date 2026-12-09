'use strict';

var fs = require('fs');
var path = require('path');

var logFilePath = path.resolve('./logs/app.log');

function ensureLogDir() {
  var dir = path.dirname(logFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function writeLog(level, message) {
  var line = '[' + new Date().toISOString() + '] [' + level + '] ' + String(message) + '\n';
  try {
    ensureLogDir();
    fs.appendFileSync(logFilePath, line, 'utf8');
  } catch (e) {
    // Fallback to console only if filesystem is read-only
  }
  if (level === 'ERROR' || level === 'SECURITY') {
    console.error(line.trim());
  } else {
    console.log(line.trim());
  }
}

module.exports = {
  info: function (msg) {
    writeLog('INFO', msg);
  },
  warn: function (msg) {
    writeLog('WARN', msg);
  },
  error: function (msg) {
    writeLog('ERROR', msg);
  },
  security: function (msg) {
    writeLog('SECURITY', msg);
  }
};
