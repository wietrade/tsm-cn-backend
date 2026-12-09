'use strict';
// 运行: node --no-warnings test/app.test.js (在 backend 目录下)
const assert = require('assert');
const http = require('http');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const NOW = 1800000000;

async function start(opt) {
  const server = http.createServer(createApp({ now: () => NOW, ...opt }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: 'http://127.0.0.1:' + server.address().port };
}

const upload = (base, body, key = 'secret-key-1') =>
  fetch(base + '/api/v1/auction-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const scanBody = () => ({
  realmKey: 'R1-Alliance',
  regionKey: 'Forever-TW',
  scannedAt: NOW - 100,
  items: [[25, [[100, 3], [120, 2]]], ['i:36', [[500, 1]]], ['!!bad', [[1, 1]]]],
});

(async () => {
  const db = openDb();
  const { server, base } = await start({ db, apiKeys: ['secret-key-1', 'secret-key-2'], maxBody: 100000 });
  try {
    // 健康检查、404
    let r = await fetch(base + '/health');
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).status, 'ok');
    assert.strictEqual((await fetch(base + '/nope')).status, 404);

    // 认证
    r = await upload(base, scanBody(), null);
    assert.strictEqual(r.status, 401);
    assert.strictEqual((await r.json()).error_code, 'MISSING_API_KEY');
    r = await upload(base, scanBody(), 'wrong-key');
    assert.strictEqual(r.status, 403);
    r = await fetch(base + '/api/v1/appdata?realm=R1-Alliance&region=Forever-TW');
    assert.strictEqual(r.status, 401);
    // 也支持 X-API-Key 头
    r = await fetch(base + '/api/v1/appdata?realm=R1-Alliance&region=Forever-TW', { headers: { 'X-API-Key': 'secret-key-2' } });
    assert.strictEqual(r.status, 200);

    // 上传成功，非法物品被统计为 rejected
    r = await upload(base, scanBody());
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { status: 'success', result: 'inserted', items: 2, rejected: 1 });
    // 同一个 Key 重复上传同一次扫描 -> duplicate
    r = await upload(base, scanBody());
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).result, 'duplicate');

    // 格式错误
    r = await upload(base, '{not json');
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).error_code, 'INVALID_JSON');
    r = await upload(base, { realmKey: 'R1-Alliance' });
    assert.strictEqual(r.status, 400);
    r = await upload(base, { ...scanBody(), realmKey: 'bad;realm' });
    assert.strictEqual(r.status, 400);
    r = await upload(base, { ...scanBody(), scannedAt: NOW + 99999 });
    assert.strictEqual((await r.json()).error_code, 'INVALID_TIME');

    // 下载 AppData.lua: 7 行，包含刚上传的数据
    r = await fetch(base + '/api/v1/appdata?realm=R1-Alliance&region=Forever-TW', { headers: { Authorization: 'Bearer secret-key-1' } });
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-type').startsWith('text/plain'));
    const lua = await r.text();
    const lines = lua.trimEnd().split('\n');
    assert.strictEqual(lines.length, 9);
    const dataLine = lines.find((l) => l.includes('"AUCTIONDB_NON_COMMODITY_DATA","R1-Alliance"'));
    assert.ok(dataLine, '缺少 NON_COMMODITY_DATA 行');
    assert.ok(dataLine.includes('data={{25,34,5,34},{36,FK,1,FK}}'), dataLine);
    assert.ok(lines.some((l) => l.includes('"AUCTIONDB_REGION_STAT","Forever-TW"')));
    assert.ok(lines[8].includes('lastSync=' + NOW));
    assert.ok(lines.some((l) => l.includes('"AUCTIONDB_COMMODITY_DATA","Forever-TW"')), '缺少 COMMODITY_DATA 行');
    // 查询参数不合法
    r = await fetch(base + '/api/v1/appdata?realm=a;b&region=Forever-TW', { headers: { Authorization: 'Bearer secret-key-1' } });
    assert.strictEqual(r.status, 400);

    // 状态
    const st = await (await fetch(base + '/api/v1/status')).json();
    assert.strictEqual(st.stats.scans, 1);
    assert.strictEqual(st.stats.realms, 1);
    assert.strictEqual(st.stats.lastScanAt, NOW - 100);

    // 请求体过大 (上限 100000 字节)
    r = await upload(base, JSON.stringify({ pad: 'x'.repeat(150000) }));
    assert.strictEqual(r.status, 413);
  } finally {
    server.close();
  }

  // 没有配置 API Key -> 503
  const s2 = await start({ db: openDb(), apiKeys: [] });
  try {
    const r = await upload(s2.base, scanBody());
    assert.strictEqual(r.status, 503);
  } finally {
    s2.server.close();
  }

  console.log('app tests OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
