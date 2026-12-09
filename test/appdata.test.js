'use strict';
// 运行: node test/appdata.test.js (在 backend 目录下)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { encodeValue, decodeValue, buildPayload, decodePayload } = require('../src/appdata/encoder');
const { buildAppDataLua } = require('../src/appdata/builder');

// 1. 用 TSM 自带 AppData.lua 里真实出现的值验证编码
assert.strictEqual(encodeValue(100), '34');
assert.strictEqual(encodeValue(6000), '5RG');
assert.strictEqual(encodeValue(525000), 'G0M8');
assert.strictEqual(encodeValue(1000100), 'UGL4');
assert.strictEqual(decodeValue('5RG'), 6000);
assert.strictEqual(decodeValue('G0M8'), 525000);
assert.strictEqual(decodeValue('UGL4'), 1000100);

// 2. 往返测试，包含超过 2^30 的大数
for (const v of [0, 1, 31, 32, 1023, 2 ** 30 - 1, 2 ** 30, 2 ** 30 + 5, 123456789012, 2 ** 40]) {
  assert.strictEqual(decodeValue(encodeValue(v)), v, 'roundtrip ' + v);
}

// 3. 数据字符串往返
const payload = buildPayload({
  downloadTime: 1796734042,
  fields: ['minBuyout', 'numAuctions'],
  rows: [[25, 100, 3], ['i:123:456', 2 ** 31, 1]],
});
assert.deepStrictEqual(decodePayload(payload).rows, [['i:25', 100, 3], ['i:123:456', 2 ** 31, 1]]);

// 4. 整个文件: 行数、与 TSM 原始行逐字对比
const out = buildAppDataLua({
  realmKey: 'PvP-Alliance',
  regionKey: 'Forever-TW',
  lastSync: 1796736629,
  sets: {
    AUCTIONDB_COMMODITY_HISTORICAL: { downloadTime: 1796661071, rows: [] },
    AUCTIONDB_NON_COMMODITY_HISTORICAL: { downloadTime: 1796661071, rows: [[25, 100], [38, 6000], [44, 525000]] },
  },
});
const lines = out.trimEnd().split('\n');
assert.strictEqual(lines.length, 9);
assert.strictEqual(lines[8], 'select(2, ...).LoadData("APP_INFO","Global",[[return {version="1.0.16",lastSync=1796736629,message={id=0,msg=""},news={}}]]) --<APP_INFO,Global,1796736629>');
assert.strictEqual(lines[2], 'select(2, ...).LoadData("AUCTIONDB_COMMODITY_HISTORICAL","Forever-TW",[[return {downloadTime=1796661071,fields={"itemString","historical"},data={}}]]) --<AUCTIONDB_COMMODITY_HISTORICAL,Forever-TW,1796661071>');
assert.ok(lines[5].includes('data={{25,34},{38,5RG},{44,G0M8}}'), '非商品物品行格式');

// 5. 每一行都能被解析
const lineRe = /^select\(2, \.\.\.\)\.LoadData\("([A-Z_]+)","([^"]+)",\[\[(.*)\]\]\) --<([^>]*)>$/;
for (const line of lines) {
  const m = lineRe.exec(line);
  assert.ok(m, '行格式不对: ' + line.slice(0, 80));
  if (m[1] !== 'APP_INFO') decodePayload(m[3]);
}

fs.writeFileSync(path.join(os.tmpdir(), 'AppData_test.lua'), out);
console.log('appdata tests OK, 输出样例: ' + path.join(os.tmpdir(), 'AppData_test.lua'));
