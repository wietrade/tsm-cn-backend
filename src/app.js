'use strict';
// HTTP 接口 (只用 Node 自带的 http 模块，无第三方依赖)
//   GET  /health                 健康检查(无需认证)
//   GET  /api/v1/status          统计信息
//   POST /api/v1/auction-scan    上传一次扫描(需要 API Key)
//   GET  /api/v1/appdata         下载聚合后的 AppData.lua(需要 API Key)
//   GET  /api/v1/addons/manifest 插件清单(无需认证)：最新版本 + 下载地址
//   GET  /api/v1/app/update      程序更新清单(无需认证)：与 GitHub Pages 上的 update.json 同结构
//   GET  /addons/<file>          插件压缩包下载(无需认证)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { insertScan, ValidationError } = require('./db');
const { buildSets } = require('./aggregate/aggregate');
const { buildAppDataLua } = require('./appdata/builder');
const { DEFAULT_MANIFEST_FILE, DEFAULT_ADDONS_DIR, createManifestReader, resolveAddonFile } = require('./addons');

const DEFAULT_APP_UPDATE_FILE = path.join(__dirname, '..', 'data', 'app-update.json');

const MAX_BODY = 50 * 1024 * 1024;
const KEY_RE = /^[\p{L}\p{N} _.\-]{1,64}$/u;
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || 'https://api-tsmcn.nowhub.org').replace(/\/+$/, '');

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new HttpError(413, 'TOO_LARGE', '请求体过大'));
        return; // 后续数据继续读掉丢弃，保证能返回响应
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (!failed) reject(err);
    });
  });
}

/**
 * @param {object} opt
 * @param {import('node:sqlite').DatabaseSync} opt.db
 * @param {string[]} opt.apiKeys  允许的 API Key；为空时上传和下载都返回 503
 * @param {() => number} [opt.now]
 * @param {(level:string, msg:string) => void} [opt.log]
 * @param {string} [opt.manifestFile] 插件清单 JSON 路径，默认 backend/data/addons.json
 * @param {string} [opt.addonsDir]    插件压缩包目录，默认 backend/data/addons
 * @param {string} [opt.downloadBase] 压缩包下载地址前缀，默认 PUBLIC_BASE_URL
 * @returns {(req, res) => void} 可直接交给 http.createServer
 */
function createApp({ db, apiKeys = [], maxBody = MAX_BODY, now = () => Math.floor(Date.now() / 1000), log = () => {},
  manifestFile = DEFAULT_MANIFEST_FILE, addonsDir = DEFAULT_ADDONS_DIR, downloadBase = `${PUBLIC_BASE_URL}/addons`,
  appUpdateFile = DEFAULT_APP_UPDATE_FILE }) {
  const keyDigests = new Set(apiKeys.filter(Boolean).map(sha256));
  const readManifest = createManifestReader({ file: manifestFile, downloadBase, log });

  // 返回上传者标识: API Key 哈希的前 16 位，不暴露 Key 本身
  function authenticate(req) {
    if (keyDigests.size === 0) throw new HttpError(503, 'AUTH_NOT_CONFIGURED', '服务器未配置 API Key');
    const auth = req.headers.authorization;
    let key = '';
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) key = auth.slice(7).trim();
    else if (typeof req.headers['x-api-key'] === 'string') key = req.headers['x-api-key'].trim();
    if (!key) throw new HttpError(401, 'MISSING_API_KEY', '缺少 API Key');
    const digest = sha256(key);
    if (!keyDigests.has(digest)) throw new HttpError(403, 'INVALID_API_KEY', 'API Key 无效');
    return digest.slice(0, 16);
  }

  async function handleUpload(req, res) {
    const uploader = authenticate(req);
    const text = await readBody(req, maxBody);
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'JSON 无法解析');
    }
    if (!body || typeof body !== 'object' || !Array.isArray(body.items)) {
      throw new HttpError(400, 'INVALID_FORMAT', '缺少 items 数组');
    }
    // items 的每一项: [itemString, [[单价, 数量], ...]]
    const items = body.items.map((e) =>
      Array.isArray(e) ? { itemString: e[0], points: Array.isArray(e[1]) ? e[1] : [] } : null
    );
    const result = insertScan(db, {
      realmKey: body.realmKey,
      regionKey: body.regionKey,
      scannedAt: body.scannedAt,
      uploader,
      items,
    }, now());
    log('INFO', `scan ${result.status} realm=${body.realmKey} uploader=${uploader} items=${result.items ?? 0}`);
    sendJson(res, 200, { status: 'success', result: result.status, items: result.items ?? 0, rejected: result.rejected ?? 0 });
  }

  function handleAppData(req, res, url) {
    authenticate(req);
    const realmKey = url.searchParams.get('realm') || '';
    const regionKey = url.searchParams.get('region') || '';
    if (!KEY_RE.test(realmKey) || !KEY_RE.test(regionKey)) {
      throw new HttpError(400, 'INVALID_QUERY', 'realm 和 region 必填且格式要正确');
    }
    const t = now();
    const sets = buildSets(db, { realmKey, regionKey, now: t });
    const lua = buildAppDataLua({ realmKey, regionKey, lastSync: t, sets });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(lua) });
    res.end(lua);
  }

  function handleStatus(res) {
    const count = (sql) => Number(db.prepare(sql).get().n);
    sendJson(res, 200, {
      status: 'success',
      server: { version: '2.0.0', uptime: process.uptime(), time: now() },
      stats: {
        scans: count('SELECT COUNT(*) AS n FROM scans'),
        realms: count('SELECT COUNT(DISTINCT realm_key) AS n FROM scans'),
        lastScanAt: Number(db.prepare('SELECT COALESCE(MAX(scanned_at), 0) AS t FROM scans').get().t),
      },
    });
  }

  function handleAppUpdate(res) {
    let text;
    try {
      text = fs.readFileSync(appUpdateFile, 'utf8');
    } catch {
      throw new HttpError(404, 'NO_MANIFEST', '服务器未配置程序更新清单');
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-cache',
    });
    res.end(text);
  }

  function handleManifest(res) {
    const body = JSON.stringify({ status: 'success', ...readManifest() });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  }

  function handleAddonDownload(req, res, url) {
    const name = decodeURIComponent(url.pathname.slice('/addons/'.length));
    const file = resolveAddonFile(addonsDir, name);
    if (!file) throw new HttpError(400, 'INVALID_FILE', '文件名不合法');
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    }
    if (!stat.isFile()) throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': stat.size,
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'public, max-age=300',
    });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  }

  return async function app(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = `${req.method} ${url.pathname}`;
      if (route === 'GET /health') return sendJson(res, 200, { status: 'ok', time: now() });
      if (route === 'GET /api/v1/status') return handleStatus(res);
      if (route === 'POST /api/v1/auction-scan') return await handleUpload(req, res);
      if (route === 'GET /api/v1/appdata') return handleAppData(req, res, url);
      if (route === 'GET /api/v1/addons/manifest') return handleManifest(res);
      if (route === 'GET /api/v1/app/update') return handleAppUpdate(res);
      if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/addons/')) return handleAddonDownload(req, res, url);
      throw new HttpError(404, 'NOT_FOUND', '接口不存在');
    } catch (err) {
      if (err instanceof HttpError) {
        const headers = err.status === 413 ? { Connection: 'close' } : undefined;
        if (headers) res.setHeader('Connection', 'close');
        return sendJson(res, err.status, { status: 'error', error_code: err.code, message: err.message });
      }
      if (err instanceof ValidationError) {
        return sendJson(res, 400, { status: 'error', error_code: err.code, message: err.message });
      }
      log('ERROR', `unhandled: ${err && err.stack ? err.stack : err}`);
      return sendJson(res, 500, { status: 'error', error_code: 'SERVER_ERROR', message: '服务器内部错误' });
    }
  };
}

module.exports = { createApp, HttpError };
