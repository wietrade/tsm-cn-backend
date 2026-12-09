'use strict';
// 运行: node --no-warnings test/aggregate.test.js (在 backend 目录下)
const assert = require('assert');
const { openDb, insertScan } = require('../src/db');
const { buildSets } = require('../src/aggregate/aggregate');
const { buildAppDataLua } = require('../src/appdata/builder');
const { decodePayload } = require('../src/appdata/encoder');

const DAY = 86400;
const NOW = 1800000000;
const db = openDb();

function add(realmKey, regionKey, scannedAt, uploader, items) {
  const r = insertScan(db, { realmKey, regionKey, scannedAt, uploader, items }, NOW);
  assert.strictEqual(r.status, 'inserted');
}

// 服务器 R1：物品 25 在 10 天前 100、约 2 天前 200、1 小时前 150(2 件)；物品 36 只在约 2 天前出现过 500
add('R1-Alliance', 'Forever-TW', NOW - 10 * DAY, 'up_aaaa', [{ itemString: 25, points: [[100, 1]] }]);
add('R1-Alliance', 'Forever-TW', NOW - 2 * DAY - 100, 'up_aaaa', [
  { itemString: 25, points: [[200, 1]] },
  { itemString: 36, points: [[500, 1]] },
]);
add('R1-Alliance', 'Forever-TW', NOW - 3600, 'up_aaaa', [{ itemString: 25, points: [[150, 2]] }]);
// 同区域另一个服务器 R2：物品 25 是 300
add('R2-Horde', 'Forever-TW', NOW - 1000, 'up_bbbb', [{ itemString: 25, points: [[300, 1]] }]);
// 其他区域的数据不应混进来
add('X-Alliance', 'Forever-US', NOW - 500, 'up_cccc', [{ itemString: 25, points: [[9999, 1]] }]);

const sets = buildSets(db, { realmKey: 'R1-Alliance', regionKey: 'Forever-TW', now: NOW });

// 物品 25: 最近一次(1 小时前) min=150 num=2; 近 3 天的扫描值是 200 和 150 -> 中位数 175
assert.deepStrictEqual(sets.AUCTIONDB_NON_COMMODITY_DATA.rows, [[25, 150, 2, 175]]);
// marketValue: 三个不同日期的每日值 100/200/150 的中位数 = 150; 物品 36 只有一天 500
assert.deepStrictEqual(sets.AUCTIONDB_NON_COMMODITY_SCAN_STAT.rows, [[25, 150], [36, 500]]);
assert.deepStrictEqual(sets.AUCTIONDB_NON_COMMODITY_HISTORICAL.rows, [[25, 150], [36, 500]]);
// 区域: 物品 25 取 R1(150) 和 R2(300) 的中位数 225；物品 36 只有 R1 -> 500；其他区域的 9999 不参与
assert.deepStrictEqual(sets.AUCTIONDB_REGION_STAT.rows, [[25, 225], [36, 500]]);
assert.deepStrictEqual(sets.AUCTIONDB_REGION_HISTORICAL.rows, [[25, 225], [36, 500]]);
assert.deepStrictEqual(sets.AUCTIONDB_COMMODITY_DATA.rows, [[25, 150, 2, 175]]);
assert.deepStrictEqual(sets.AUCTIONDB_COMMODITY_HISTORICAL.rows, [[25, 150], [36, 500]]);
// 时间取该范围内最近一次扫描
assert.strictEqual(sets.AUCTIONDB_NON_COMMODITY_DATA.downloadTime, NOW - 3600);
assert.strictEqual(sets.AUCTIONDB_REGION_STAT.downloadTime, NOW - 1000);

// 没有数据的服务器: 各表为空，downloadTime 不给
const empty = buildSets(db, { realmKey: 'Nobody-Horde', regionKey: 'Forever-ZZ', now: NOW });
assert.deepStrictEqual(empty.AUCTIONDB_NON_COMMODITY_DATA, { downloadTime: undefined, rows: [] });
assert.deepStrictEqual(empty.AUCTIONDB_COMMODITY_DATA.rows, []);

// 超过 60 天的扫描不参与统计
const db2 = openDb();
insertScan(db2, { realmKey: 'R1-Alliance', regionKey: 'Forever-TW', scannedAt: NOW - 80 * DAY, uploader: 'up_aaaa', items: [{ itemString: 25, points: [[100, 1]] }] }, NOW);
assert.deepStrictEqual(buildSets(db2, { realmKey: 'R1-Alliance', regionKey: 'Forever-TW', now: NOW }).AUCTIONDB_NON_COMMODITY_SCAN_STAT.rows, []);

// 端到端: 生成 AppData.lua 再解码，数值一致
const lua = buildAppDataLua({ realmKey: 'R1-Alliance', regionKey: 'Forever-TW', lastSync: NOW, sets });
const lines = lua.trimEnd().split('\n');
assert.strictEqual(lines.length, 9);
const re = /^select\(2, \.\.\.\)\.LoadData\("([A-Z_]+)","([^"]+)",\[\[(.*)\]\]\) --<([^>]*)>$/;
const byTag = {};
for (const line of lines) {
  const m = re.exec(line);
  assert.ok(m, '行格式不对: ' + line.slice(0, 80));
  byTag[m[1]] = m;
}
const stat = decodePayload(byTag.AUCTIONDB_NON_COMMODITY_SCAN_STAT[3]);
assert.deepStrictEqual(stat.fields, ['marketValue']);
assert.deepStrictEqual(stat.rows, [['i:25', 150], ['i:36', 500]]);
assert.strictEqual(stat.downloadTime, NOW - 3600);
assert.strictEqual(byTag.AUCTIONDB_REGION_STAT[2], 'Forever-TW');
assert.strictEqual(byTag.AUCTIONDB_NON_COMMODITY_DATA[2], 'R1-Alliance');
assert.deepStrictEqual(decodePayload(byTag.AUCTIONDB_NON_COMMODITY_DATA[3]).rows, [['i:25', 150, 2, 175]]);

console.log('aggregate tests OK');
