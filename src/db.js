'use strict';
// 存储层: SQLite (Node 自带 node:sqlite，需要 Node >= 22.13，无需额外安装依赖)
const { DatabaseSync } = require('node:sqlite');
const { summarize } = require('./aggregate/market');

const SCHEMA_VERSION = 1;
const MAX_ITEMS_PER_SCAN = 200000;
const MAX_SCAN_AGE = 90 * 86400; // 超过 90 天的扫描时间不接受
const MAX_FUTURE = 3600; // 扫描时间不能比服务器时间晚超过 1 小时
const SAME_SNAPSHOT_WINDOW = 300; // 同内容的「同一次快照」判重窗口（秒）
// 服务器键如 PvP-Alliance；国服名称可能是中文，所以允许 Unicode 字母和数字
const REALM_RE = /^[\p{L}\p{N} _.\-]{1,64}$/u;
const UPLOADER_RE = /^[A-Za-z0-9_\-]{4,64}$/;
// 物品: 纯数字 ID，或 i:123 / i:123::i456 / p:123 这类 itemString
const ITEM_RE = /^(?:\d+|[a-z]:[A-Za-z0-9:_\-]{1,60})$/;

class ValidationError extends Error {
  constructor(message, code = 'INVALID_FORMAT') {
    super(message);
    this.name = 'ValidationError';
    this.code = code;
  }
}

function migrate(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version >= SCHEMA_VERSION) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS scans (
      id          INTEGER PRIMARY KEY,
      realm_key   TEXT    NOT NULL,
      region_key  TEXT    NOT NULL,
      scanned_at  INTEGER NOT NULL,
      uploader    TEXT    NOT NULL,
      item_count  INTEGER NOT NULL,
      received_at INTEGER NOT NULL,
      UNIQUE (realm_key, scanned_at, uploader)
    );
    CREATE INDEX IF NOT EXISTS idx_scans_realm_time ON scans (realm_key, scanned_at);
    CREATE INDEX IF NOT EXISTS idx_scans_region_time ON scans (region_key, scanned_at);
    CREATE TABLE IF NOT EXISTS scan_items (
      scan_id      INTEGER NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
      item_string  TEXT    NOT NULL,
      min_buyout   INTEGER NOT NULL,
      num_auctions INTEGER NOT NULL,
      market_value INTEGER NOT NULL,
      PRIMARY KEY (scan_id, item_string)
    ) WITHOUT ROWID;
    PRAGMA user_version = ${SCHEMA_VERSION};
  `);
}

/** 打开(或创建)数据库。file 缺省为内存库，测试用 */
function openDb(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function canonicalItem(item) {
  const s = String(item);
  return /^\d+$/.test(s) ? 'i:' + s : s;
}

/**
 * 折叠到基础物品，保证 AppData 里一定有 base 键（TSM 查价时先按等级键，再回退到 base）:
 *   i:123::1:12720 -> i:123       （官方 fullScan 的变体键：词缀/等级修饰）
 *   p:123:25:3     -> p:123       （宠物）
 *   i:123::i456    -> i:123::i456 （等级键保持原样）
 *   i:123 / 123    -> i:123
 */
function baseItemString(item) {
  const s = canonicalItem(item);
  if (/^[ip]:\d+::i\d+$/.test(s)) return s;
  const m = /^([ip]:\d+)/.exec(s);
  return m ? m[1] : s;
}

/**
 * 查找内容完全相同的近期扫描（同上传者/同服/同区）。
 * @returns {number|null} 命中的 scan id，没有则为 null
 */
function findSameSnapshot(db, { realmKey, regionKey, uploader, scannedAt, rows }) {
  const candidates = db
    .prepare(
      'SELECT id FROM scans WHERE realm_key = ? AND region_key = ? AND uploader = ? AND item_count = ? ' +
        'AND ABS(scanned_at - ?) <= ? ORDER BY scanned_at DESC'
    )
    .all(realmKey, regionKey, uploader, rows.length, scannedAt, SAME_SNAPSHOT_WINDOW);
  if (candidates.length === 0) return null;

  const load = db.prepare(
    'SELECT item_string, min_buyout, num_auctions, market_value FROM scan_items WHERE scan_id = ?'
  );
  const sig = (item, min, num, mv) => `${item}|${min}|${num}|${mv}`;
  const mine = new Set(rows.map(([item, s]) => sig(item, s.minBuyout, s.numAuctions, s.marketValue)));
  for (const c of candidates) {
    const theirs = load.all(c.id);
    if (theirs.length !== mine.size) continue;
    if (theirs.every((r) => mine.has(sig(r.item_string, r.min_buyout, r.num_auctions, r.market_value)))) return c.id;
  }
  return null;
}

/**
 * 写入一次扫描
 * @param {DatabaseSync} db
 * @param {{realmKey:string, regionKey:string, scannedAt:number, uploader:string,
 *          items:Array<{itemString:string|number, points:Array<[number,number]>}>}} scan
 * @returns {{status:'inserted',scanId:number,items:number,rejected:number}|{status:'duplicate'}}
 */
function insertScan(db, scan, now = Math.floor(Date.now() / 1000)) {
  const { realmKey, regionKey, scannedAt, uploader, items } = scan || {};
  if (typeof realmKey !== 'string' || !REALM_RE.test(realmKey)) throw new ValidationError('realmKey 无效');
  if (typeof regionKey !== 'string' || !REALM_RE.test(regionKey)) throw new ValidationError('regionKey 无效');
  if (typeof uploader !== 'string' || !UPLOADER_RE.test(uploader)) throw new ValidationError('uploader 无效');
  if (!Number.isInteger(scannedAt) || scannedAt > now + MAX_FUTURE || scannedAt < now - MAX_SCAN_AGE) {
    throw new ValidationError('scannedAt 超出允许范围', 'INVALID_TIME');
  }
  if (!Array.isArray(items) || items.length === 0) throw new ValidationError('items 不能为空');
  if (items.length > MAX_ITEMS_PER_SCAN) throw new ValidationError('items 过多', 'TOO_LARGE');

  // 官方 fullScan 会按词缀/等级把同一物品拆成多行（i:123 与 i:123::1:12720 等），
  // AppData 只需要基础物品行：先折叠再汇总，同价数量相加（与插件端逻辑一致）
  const grouped = new Map();
  let rejected = 0;
  for (const it of items) {
    if (!it || !ITEM_RE.test(String(it.itemString)) || !Array.isArray(it.points)) {
      rejected++;
      continue;
    }
    const base = baseItemString(it.itemString);
    const list = grouped.get(base);
    if (list) list.push(...it.points);
    else grouped.set(base, [...it.points]);
  }
  const rows = [];
  for (const [item, points] of grouped) {
    const s = summarize(points);
    if (s) rows.push([item, s]);
    else rejected++;
  }
  if (rows.length === 0) throw new ValidationError('没有有效的物品数据');

  // 同一次拍卖快照会被重复上传（例如插件自己扫了一遍 + 又把官方 fullScan 导入上传），
  // 唯一键(时间)拦不住：同一上传者、同服同区、内容完全一致、时间相差在窗口内 → 判重
  const sameSnapshot = findSameSnapshot(db, { realmKey, regionKey, uploader, scannedAt, rows });
  if (sameSnapshot !== null) return { status: 'duplicate' };

  db.exec('BEGIN');
  try {
    const info = db
      .prepare('INSERT OR IGNORE INTO scans (realm_key, region_key, scanned_at, uploader, item_count, received_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(realmKey, regionKey, scannedAt, uploader, rows.length, now);
    if (info.changes === 0) {
      db.exec('ROLLBACK');
      return { status: 'duplicate' };
    }
    const scanId = Number(info.lastInsertRowid);
    const ins = db.prepare('INSERT OR REPLACE INTO scan_items (scan_id, item_string, min_buyout, num_auctions, market_value) VALUES (?, ?, ?, ?, ?)');
    for (const [item, s] of rows) ins.run(scanId, item, s.minBuyout, s.numAuctions, s.marketValue);
    db.exec('COMMIT');
    return { status: 'inserted', scanId, items: rows.length, rejected };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** 删除 scanned_at 早于 now - maxAgeSeconds 的扫描，返回删除的扫描数 */
function pruneOlderThan(db, maxAgeSeconds, now = Math.floor(Date.now() / 1000)) {
  return Number(db.prepare('DELETE FROM scans WHERE scanned_at < ?').run(now - maxAgeSeconds).changes);
}

module.exports = { openDb, insertScan, pruneOlderThan, canonicalItem, baseItemString, ValidationError, MAX_SCAN_AGE };
