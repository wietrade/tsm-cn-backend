'use strict';
// 插件清单：客户端据此判断「是否安装 / 是否该升级」。
// 清单文件默认 backend/data/addons.json，可随时改（改完无需重启，下次请求即生效）：
// {
//   "updatedAt": "2026-12-09T10:00:00Z",
//   "addons": [
//     { "id": "TSM_CNScan", "title": "TSM CN Scan", "required": true,
//       "latest": "2.0.0", "minSupported": "1.0.0",
//       "files": [ { "version": "2.0.0", "url": "...zip", "sha256": "...", "size": 1234 } ] }
//   ]
// }
const fs = require('fs');
const path = require('path');

const DEFAULT_MANIFEST_FILE = path.join(__dirname, '..', 'data', 'addons.json');
const DEFAULT_ADDONS_DIR = path.join(__dirname, '..', 'data', 'addons');
const SAFE_FILE_RE = /^[A-Za-z0-9._-]{1,128}$/;

// 清单文件缺失/损坏时的兜底：告诉客户端该装哪些插件，但不提供下载
function defaultManifest() {
  return {
    updatedAt: null,
    source: 'builtin',
    addons: [
      { id: 'TSM_CNScan', title: 'TSM CN Scan', required: true, latest: '2.0.0', minSupported: '1.0.0', files: [] },
      { id: 'TradeSkillMaster', title: 'TradeSkillMaster', required: true, latest: null, minSupported: null, files: [] },
      { id: 'TradeSkillMaster_AppHelper', title: 'TSM App Helper', required: true, latest: null, minSupported: null, files: [] },
    ],
  };
}

function normalizeEntry(entry, downloadBase) {
  const files = Array.isArray(entry.files) ? entry.files : [];
  const latest = typeof entry.latest === 'string' && entry.latest ? entry.latest : null;
  const withUrl = files.map((f) => {
    if (!f || typeof f !== 'object') return null;
    if (typeof f.url === 'string' && f.url) return f;
    if (typeof f.file !== 'string' || !SAFE_FILE_RE.test(f.file)) return null;
    return { ...f, url: `${downloadBase.replace(/\/+$/, '')}/${f.file}` };
  }).filter(Boolean);
  const latestFile = latest ? withUrl.find((f) => f.version === latest) || null : null;
  return {
    id: entry.id,
    title: entry.title || entry.id,
    required: entry.required !== false,
    latest,
    minSupported: typeof entry.minSupported === 'string' ? entry.minSupported : null,
    downloadUrl: latestFile ? latestFile.url : null,
    sha256: latestFile && typeof latestFile.sha256 === 'string' ? latestFile.sha256 : null,
    size: latestFile && Number.isFinite(latestFile.size) ? latestFile.size : null,
    files: withUrl,
  };
}

function normalizeManifest(raw, downloadBase) {
  if (!raw || !Array.isArray(raw.addons)) return null;
  const addons = raw.addons
    .filter((e) => e && typeof e.id === 'string' && SAFE_FILE_RE.test(e.id))
    .map((e) => normalizeEntry(e, downloadBase));
  if (addons.length === 0) return null;
  return {
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    source: 'file',
    addons,
  };
}

/**
 * 读取清单（带 mtime 缓存）。文件缺失/格式错误时返回内置兜底清单。
 * @param {object} opt
 * @param {string} [opt.file]
 * @param {string} opt.downloadBase
 * @param {(level:string, msg:string) => void} [opt.log]
 */
function createManifestReader({ file = DEFAULT_MANIFEST_FILE, downloadBase, log = () => {} }) {
  let cache = { mtimeMs: -1, manifest: null };
  return function readManifest() {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return defaultManifest();
    }
    if (stat.mtimeMs !== cache.mtimeMs) {
      try {
        const parsed = normalizeManifest(JSON.parse(fs.readFileSync(file, 'utf8')), downloadBase);
        if (!parsed) {
          log('WARN', `插件清单 ${file} 内容不合法，已使用内置清单`);
          cache = { mtimeMs: stat.mtimeMs, manifest: defaultManifest() };
        } else {
          cache = { mtimeMs: stat.mtimeMs, manifest: parsed };
        }
      } catch (err) {
        log('WARN', `插件清单读取失败(${err.message})，已使用内置清单`);
        cache = { mtimeMs: stat.mtimeMs, manifest: defaultManifest() };
      }
    }
    return cache.manifest;
  };
}

/** 解析 /addons/<file> 请求，返回安全的绝对路径；不在白名单内返回 null */
function resolveAddonFile(dir, name) {
  if (typeof name !== 'string' || !SAFE_FILE_RE.test(name)) return null;
  const base = path.resolve(dir);
  const full = path.join(base, name);
  if (path.dirname(full) !== base) return null;
  return full;
}

module.exports = {
  DEFAULT_MANIFEST_FILE,
  DEFAULT_ADDONS_DIR,
  defaultManifest,
  createManifestReader,
  resolveAddonFile,
};
