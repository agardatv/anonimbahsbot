'use strict';

const fs = require('fs');
const path = require('path');

const logFilePath = path.resolve('./logs/app.log');

const ensureLogDir = () => {
  const dir = path.dirname(logFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
};

const writeLog = (level, message) => {
  const line = `[${new Date().toISOString()}] [${level}] ${String(message)}\n`;
  try {
    ensureLogDir();
    fs.appendFileSync(logFilePath, line, 'utf8');
  } catch {
    // Fallback to console only if filesystem is read-only
  }
  if (level === 'ERROR' || level === 'SECURITY') {
    console.error(line.trim());
  } else {
    console.log(line.trim());
  }
};

module.exports = {
  info: (msg) => writeLog('INFO', msg),
  warn: (msg) => writeLog('WARN', msg),
  error: (msg) => writeLog('ERROR', msg),
  security: (msg) => writeLog('SECURITY', msg)
};
