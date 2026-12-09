'use strict';
// 把历史扫描里按词缀/等级拆开的变体物品键折叠到基础键，和 insertScan() 的新行为对齐。
//
//   i:123::1:12720 -> i:123
//   p:2118:25:3    -> p:2118
//   i:123::i456    -> i:123::i456  (等级键保持)
//
// 同一次扫描里同一个基础键有多行时合并：minBuyout 取最小、numAuctions 求和、
// marketValue 按 numAuctions 加权平均（原始价格点已丢失，这是等价近似）。
//
// 用法:
//   node tools/fold-variant-keys.js --db <path>            # dry-run，只打印
//   node tools/fold-variant-keys.js --db <path> --apply    # 先备份再改
const fs = require('node:fs');
const path = require('node:path');
const { openDb, baseItemString } = require('../src/db');

/** 只挑出需要折叠的行（变体键） */
function isVariantKey(itemString) {
  return itemString !== baseItemString(itemString);
}

/**
 * 折叠一个库里的变体行
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{apply?:boolean, log?:(msg:string)=>void}} [opt]
 * @returns {{scans:number, variantRows:number, deletedRows:number, mergedGroups:number, updatedScans:number}}
 */
function foldVariantKeys(db, opt = {}) {
  const apply = opt.apply === true;
  const log = opt.log || (() => {});
  const stats = { scans: 0, variantRows: 0, deletedRows: 0, mergedGroups: 0, updatedScans: 0 };

  const scans = db.prepare('SELECT id, item_count FROM scans ORDER BY id').all();
  const selectRows = db.prepare('SELECT item_string, min_buyout, num_auctions, market_value FROM scan_items WHERE scan_id = ?');
  const delRow = db.prepare('DELETE FROM scan_items WHERE scan_id = ? AND item_string = ?');
  const upsertRow = db.prepare(
    'INSERT INTO scan_items (scan_id, item_string, min_buyout, num_auctions, market_value) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT (scan_id, item_string) DO UPDATE SET min_buyout = excluded.min_buyout, ' +
      'num_auctions = excluded.num_auctions, market_value = excluded.market_value'
  );
  const updateCount = db.prepare('UPDATE scans SET item_count = ? WHERE id = ?');

  if (apply) db.exec('BEGIN');
  try {
    for (const scan of scans) {
      stats.scans++;
      const rows = selectRows.all(scan.id);
      const groups = new Map();
      let variantRows = 0;
      for (const r of rows) {
        const base = baseItemString(r.item_string);
        if (base !== r.item_string) variantRows++;
        const g = groups.get(base);
        if (g) {
          g.min = Math.min(g.min, r.min_buyout);
          g.num += r.num_auctions;
          g.weighted += r.market_value * r.num_auctions;
          g.rows.push(r.item_string);
        } else {
          groups.set(base, { min: r.min_buyout, num: r.num_auctions, weighted: r.market_value * r.num_auctions, rows: [r.item_string] });
        }
      }
      if (variantRows === 0) continue;
      stats.variantRows += variantRows;

      let deleted = 0;
      let added = 0;
      let merged = 0;
      const existing = new Set(rows.map((r) => r.item_string));
      for (const [base, g] of groups) {
        const variantKeys = g.rows.filter((k) => k !== base);
        if (variantKeys.length === 0) continue;
        merged++;
        deleted += variantKeys.length;
        if (!existing.has(base)) {
          added++;
          existing.add(base);
        }
        if (apply) {
          for (const key of variantKeys) delRow.run(scan.id, key);
          upsertRow.run(scan.id, base, g.min, g.num, Math.round(g.weighted / (g.num || 1)));
        }
      }
      const newCount = rows.length - deleted + added;
      if (apply && newCount !== scan.item_count) {
        updateCount.run(newCount, scan.id);
        stats.updatedScans++;
      }
      stats.deletedRows += deleted;
      stats.mergedGroups += merged;
      log(`scan ${scan.id}: ${rows.length} 行，变体 ${variantRows} 行 → 合并 ${merged} 组，删除 ${deleted} 行，item_count ${scan.item_count} → ${newCount}`);
    }
    if (apply) db.exec('COMMIT');
  } catch (err) {
    if (apply) db.exec('ROLLBACK');
    throw err;
  }
  return stats;
}

/** 统计变体行数，供检查用 */
function countVariantRows(db) {
  let suspicious = 0;
  for (const r of db.prepare('SELECT DISTINCT item_string FROM scan_items').all()) {
    if (isVariantKey(r.item_string)) suspicious++;
  }
  const total = Number(db.prepare('SELECT COUNT(*) AS n FROM scan_items').get().n);
  return { suspicious, total };
}

function main(argv) {
  const args = argv.slice(2);
  const dbArg = args.indexOf('--db');
  const dbFile = dbArg >= 0 ? args[dbArg + 1] : process.env.DB_FILE || path.join(__dirname, '..', 'data', 'tsm-cn.db');
  const apply = args.includes('--apply');
  if (!fs.existsSync(dbFile)) {
    console.error(`数据库不存在: ${dbFile}`);
    process.exit(1);
  }
  if (apply) {
    const backup = `${dbFile}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(dbFile, backup);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(dbFile + suffix)) fs.copyFileSync(dbFile + suffix, backup + suffix);
    }
    console.log(`已备份到 ${backup}`);
  }
  const db = openDb(dbFile);
  console.log('折叠前:', countVariantRows(db));
  const stats = foldVariantKeys(db, { apply, log: (m) => console.log('  ' + m) });
  console.log(apply ? '折叠后:' : '折叠后(预计):', countVariantRows(db));
  console.log(`扫描 ${stats.scans} 次，变体行 ${stats.variantRows}，合并组 ${stats.mergedGroups}，删除行 ${stats.deletedRows}，更新 item_count ${stats.updatedScans} 次`);
  if (!apply) console.log('这是 dry-run；加 --apply 才会真正写入');
  db.close();
}

if (require.main === module) main(process.argv);

module.exports = { foldVariantKeys, countVariantRows, isVariantKey };
