'use strict';
// 服务入口。配置全部来自环境变量(也可以放在 backend/.env，npm start 会自动读取):
//   PORT      监听端口，默认 3000
//   HOST      监听地址，默认 127.0.0.1(只允许本机访问；放在反向代理后面或需要对外时再改成 0.0.0.0)
//   DB_FILE   SQLite 文件，默认 backend/data/tsm-cn.db
//   API_KEYS  允许的 API Key，多个用英文逗号分隔；不配置时上传和下载都会返回 503
//   PUBLIC_BASE_URL  对外访问地址(默认 https://api-tsmcn.nowhub.org)，用于拼接插件下载地址
const http = require('http');
const fs = require('fs');
const path = require('path');
const { openDb, pruneOlderThan, MAX_SCAN_AGE } = require('./db');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'tsm-cn.db');
const API_KEYS = (process.env.API_KEYS || '').split(',').map((s) => s.trim()).filter(Boolean);
const LOG_FILE = path.join(__dirname, '..', 'logs', 'out.log');
const PRUNE_INTERVAL_MS = 3600 * 1000;

function log(level, message) {
  const line = `[${level}] ${new Date().toISOString()} - ${message}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch (err) {
    console.error('日志写入失败:', err.message);
  }
}

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = openDb(DB_FILE);
const server = http.createServer(createApp({ db, apiKeys: API_KEYS, log }));

const prune = () => {
  try {
    const n = pruneOlderThan(db, MAX_SCAN_AGE);
    if (n > 0) log('INFO', `清理了 ${n} 条过期扫描`);
  } catch (err) {
    log('ERROR', '清理失败: ' + err.message);
  }
};
const timer = setInterval(prune, PRUNE_INTERVAL_MS);
timer.unref();
prune();

server.listen(PORT, HOST, () => {
  log('INFO', `listening on ${HOST}:${PORT}, db=${DB_FILE}`);
  if (API_KEYS.length === 0) log('WARN', '未配置 API_KEYS：上传和下载接口会返回 503');
});

function shutdown(signal) {
  log('INFO', `收到 ${signal}，正在关闭`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
