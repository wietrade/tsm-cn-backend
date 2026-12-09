'use strict';
// 历史变体键折叠工具的测试
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { foldVariantKeys, countVariantRows } = require('../tools/fold-variant-keys');

/** 直接插行，绕过 insertScan 的折叠，模拟折叠补丁之前入库的数据 */
function insertRawScan(db, { scannedAt, rows }) {
  const info = db
    .prepare(
      'INSERT INTO scans (realm_key, region_key, scanned_at, uploader, item_count, received_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run('Roleplay PvP-Alliance', 'Forever-CN', scannedAt, 'tester1', rows.length, scannedAt);
  const scanId = Number(info.lastInsertRowid);
  const ins = db.prepare(
    'INSERT INTO scan_items (scan_id, item_string, min_buyout, num_auctions, market_value) VALUES (?, ?, ?, ?, ?)'
  );
  for (const [item, min, num, mv] of rows) ins.run(scanId, item, min, num, mv);
  return scanId;
}

test('折叠变体键并合并到基础键', () => {
  const db = openDb();
  const scanId = insertRawScan(db, {
    scannedAt: 1700000000,
    rows: [
      ['i:123', 100, 2, 100], // 基础键 2 件，均价 100
      ['i:123::1:12720', 300, 6, 300], // 变体键 6 件，均价 300
      ['i:123::i456', 500, 1, 500], // 等级键，必须保持原样
      ['p:2118:25:3', 900, 1, 900], // 宠物键折叠到 p:2118
    ],
  });

  const before = countVariantRows(db);
  assert.deepStrictEqual(before, { suspicious: 2, total: 4 });

  const stats = foldVariantKeys(db, { apply: true });
  assert.strictEqual(stats.variantRows, 2);
  assert.strictEqual(stats.deletedRows, 2);

  const rows = db
    .prepare('SELECT item_string, min_buyout, num_auctions, market_value FROM scan_items WHERE scan_id = ? ORDER BY item_string')
    .all(scanId);
  assert.deepStrictEqual(
    rows.map((r) => [r.item_string, r.min_buyout, r.num_auctions, r.market_value]),
    [
      ['i:123', 100, 8, 250], // min(100,300)=100；数量 2+6=8；加权均价 (100*2+300*6)/8=250
      ['i:123::i456', 500, 1, 500],
      ['p:2118', 900, 1, 900],
    ]
  );

  const scan = db.prepare('SELECT item_count FROM scans WHERE id = ?').get(scanId);
  assert.strictEqual(scan.item_count, 3);
  assert.deepStrictEqual(countVariantRows(db), { suspicious: 0, total: 3 });
  db.close();
});

test('没有变体键时不动任何行', () => {
  const db = openDb();
  const scanId = insertRawScan(db, {
    scannedAt: 1700000100,
    rows: [
      ['i:123', 100, 2, 100],
      ['i:123::i456', 500, 1, 500],
    ],
  });

  const stats = foldVariantKeys(db, { apply: true });
  assert.strictEqual(stats.variantRows, 0);
  assert.strictEqual(stats.deletedRows, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM scan_items').get().n, 2);
  assert.strictEqual(db.prepare('SELECT item_count FROM scans WHERE id = ?').get(scanId).item_count, 2);
  db.close();
});
