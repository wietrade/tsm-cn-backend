'use strict';
// 运行: node --no-warnings test/db.test.js (在 backend 目录下)
const assert = require('assert');
const { openDb, insertScan, pruneOlderThan, ValidationError } = require('../src/db');

const NOW = 1800000000;
const base = () => ({
  realmKey: 'PvP-Alliance',
  regionKey: 'Forever-TW',
  scannedAt: NOW - 100,
  uploader: 'player_0001',
  items: [
    { itemString: 25, points: [[100, 3], [120, 2]] },
    { itemString: 'i:123::i456', points: [[5000, 1]] },
    { itemString: '!!bad!!', points: [[1, 1]] }, // 非法物品，计入 rejected
    { itemString: 'i:999', points: [] }, // 没有价格，计入 rejected
  ],
});
const rejects = (fn, code) => assert.throws(fn, (e) => e instanceof ValidationError && (!code || e.code === code));

const db = openDb();

// 1. 正常写入：数字 ID 会规范成 i:25，非法物品被统计为 rejected
const r = insertScan(db, base(), NOW);
assert.strictEqual(r.status, 'inserted');
assert.strictEqual(r.items, 2);
assert.strictEqual(r.rejected, 2);
const rows = db.prepare('SELECT item_string, min_buyout, num_auctions, market_value FROM scan_items ORDER BY item_string').all();
assert.deepStrictEqual(rows.map((x) => ({ ...x })), [
  { item_string: 'i:123::i456', min_buyout: 5000, num_auctions: 1, market_value: 5000 },
  { item_string: 'i:25', min_buyout: 100, num_auctions: 5, market_value: 100 },
]);

// 2. 重复上传(同服务器、同扫描时间、同上传者)被识别，不重复写入
assert.strictEqual(insertScan(db, base(), NOW).status, 'duplicate');
assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM scans').get().n, 1);
assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM scan_items').get().n, 2);

// 3. 不同上传者、或时间差超过判重窗口，算新的一次扫描
assert.strictEqual(insertScan(db, { ...base(), uploader: 'player_0002' }, NOW).status, 'inserted');
assert.strictEqual(insertScan(db, { ...base(), scannedAt: NOW - 1000 }, NOW).status, 'inserted');

// 3b. 同一上传者、内容完全相同、时间差在窗口内（插件扫描 + 导入官方 fullScan）→ 判重
const dup = insertScan(db, { ...base(), scannedAt: NOW - 40 }, NOW);
assert.strictEqual(dup.status, 'duplicate');
// 3c. 内容不同（哪怕时间相同）算新的一次扫描
assert.strictEqual(
  insertScan(db, { ...base(), scannedAt: NOW - 30, items: [{ itemString: 25, points: [[100, 4]] }] }, NOW).status,
  'inserted'
);

// 4. 国服中文服务器名可以写入
assert.strictEqual(insertScan(db, { ...base(), realmKey: '血色十字军-联盟' }, NOW).status, 'inserted');

// 5. 校验
rejects(() => insertScan(db, { ...base(), realmKey: 'bad;realm' }, NOW));
rejects(() => insertScan(db, { ...base(), realmKey: '' }, NOW));
rejects(() => insertScan(db, { ...base(), uploader: 'x' }, NOW));
rejects(() => insertScan(db, { ...base(), scannedAt: NOW + 7200 }, NOW), 'INVALID_TIME');
rejects(() => insertScan(db, { ...base(), scannedAt: NOW - 100 * 86400 }, NOW), 'INVALID_TIME');
rejects(() => insertScan(db, { ...base(), scannedAt: 1.5 }, NOW), 'INVALID_TIME');
rejects(() => insertScan(db, { ...base(), items: [] }, NOW));
rejects(() => insertScan(db, { ...base(), items: [{ itemString: 'i:1', points: [] }] }, NOW));
rejects(() => insertScan(db, null, NOW));

// 6. 清理旧数据：scan_items 随扫描一起删除
const before = db.prepare('SELECT COUNT(*) AS n FROM scans').get().n;
assert.strictEqual(before, 5);
assert.strictEqual(pruneOlderThan(db, 75, NOW), 4); // scannedAt 早于 NOW-75 的四条被删
assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM scans').get().n, 1);
assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM scan_items').get().n, 1);

// 7. 变体键折叠: 官方 fullScan 的 i:123::1:12720 等按基础物品合并，等级键 i:123::i456 保持
const folded = insertScan(db, {
  realmKey: 'PvP-Alliance',
  regionKey: 'Forever-TW',
  scannedAt: NOW - 10,
  uploader: 'player_0003',
  items: [
    { itemString: 'i:123', points: [[4000, 2], [5000, 3]] },
    { itemString: 'i:123::1:12720', points: [[5000, 1]] },
    { itemString: 'i:123::i456', points: [[9000, 1]] },
    { itemString: 'p:2118:25:3', points: [[100, 1]] },
  ],
}, NOW);
assert.strictEqual(folded.status, 'inserted');
assert.strictEqual(folded.items, 3);
assert.strictEqual(folded.rejected, 0);
const foldedRows = db.prepare('SELECT item_string, min_buyout, num_auctions FROM scan_items WHERE scan_id = ? ORDER BY item_string').all(folded.scanId);
assert.deepStrictEqual(foldedRows.map((x) => ({ ...x })), [
  { item_string: 'i:123', min_buyout: 4000, num_auctions: 6 },
  { item_string: 'i:123::i456', min_buyout: 9000, num_auctions: 1 },
  { item_string: 'p:2118', min_buyout: 100, num_auctions: 1 },
]);

console.log('db tests OK');
