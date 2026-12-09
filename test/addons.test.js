'use strict';
// 运行: node --no-warnings test/addons.test.js (在 backend 目录下)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function start(opt) {
  const server = http.createServer(createApp({ db: openDb(), apiKeys: ['k1'], ...opt }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: 'http://127.0.0.1:' + server.address().port };
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tsm-addons-'));
  const addonsDir = path.join(tmp, 'addons');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.writeFileSync(path.join(addonsDir, 'TSM_CNScan-2.0.0.zip'), 'ZIPDATA');

  // 1. 清单文件不存在 -> 内置兜底清单
  {
    const { server, base } = await start({ manifestFile: path.join(tmp, 'nope.json'), addonsDir });
    try {
      const r = await fetch(base + '/api/v1/addons/manifest');
      assert.strictEqual(r.status, 200);
      const body = await r.json();
      assert.strictEqual(body.status, 'success');
      assert.strictEqual(body.source, 'builtin');
      assert.ok(body.addons.some((a) => a.id === 'TSM_CNScan'));
    } finally {
      server.close();
    }
  }

  // 2. 清单文件存在 -> 归一化下载地址，无需认证
  {
    const manifestFile = path.join(tmp, 'addons.json');
    fs.writeFileSync(manifestFile, JSON.stringify({
      updatedAt: '2026-12-09T10:00:00Z',
      addons: [{
        id: 'TSM_CNScan', title: 'TSM CN Scan', required: true, latest: '2.1.0', minSupported: '2.0.0',
        files: [{ version: '2.1.0', file: 'TSM_CNScan-2.0.0.zip', sha256: 'abc', size: 7 }],
      }],
    }));
    const { server, base } = await start({ manifestFile, addonsDir, downloadBase: 'https://cdn.example.com/x/' });
    try {
      const body = await (await fetch(base + '/api/v1/addons/manifest')).json();
      assert.strictEqual(body.source, 'file');
      assert.strictEqual(body.updatedAt, '2026-12-09T10:00:00Z');
      assert.strictEqual(body.addons.length, 1);
      const a = body.addons[0];
      assert.strictEqual(a.latest, '2.1.0');
      assert.strictEqual(a.minSupported, '2.0.0');
      assert.strictEqual(a.downloadUrl, 'https://cdn.example.com/x/TSM_CNScan-2.0.0.zip');
      assert.strictEqual(a.size, 7);
    } finally {
      server.close();
    }
  }

  // 3. 下载接口
  {
    const { server, base } = await start({ manifestFile: path.join(tmp, 'nope.json'), addonsDir });
    try {
      const ok = await fetch(base + '/addons/TSM_CNScan-2.0.0.zip');
      assert.strictEqual(ok.status, 200);
      assert.strictEqual(await ok.text(), 'ZIPDATA');
      assert.strictEqual(await (await fetch(base + '/addons/missing.zip')).status, 404);
      assert.strictEqual(await (await fetch(base + '/addons/..%2F..%2Fetc%2Fpasswd')).status, 400);
    } finally {
      server.close();
    }
  }

  // 4. 程序更新清单接口
  {
    const updateFile = path.join(tmp, 'app-update.json');
    fs.writeFileSync(updateFile, JSON.stringify({ latest: '9.9.9', notes: 'n' }));
    const { server, base } = await start({ addonsDir, appUpdateFile: updateFile });
    try {
      const r = await fetch(base + '/api/v1/app/update');
      assert.strictEqual(r.status, 200);
      assert.strictEqual((await r.json()).latest, '9.9.9');
    } finally {
      server.close();
    }
    const missing = await start({ addonsDir, appUpdateFile: path.join(tmp, 'nope-update.json') });
    try {
      assert.strictEqual(await (await fetch(missing.base + '/api/v1/app/update')).status, 404);
    } finally {
      missing.server.close();
    }
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('addons.test.js 全部通过');
})().catch((err) => {
  console.error('测试失败:', err);
  process.exit(1);
});
