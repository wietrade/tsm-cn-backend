'use strict';
// 历史聚合：把数据库里的多次扫描算成 AppData.lua 需要的各个字段（我们自己的口径，非 TSM 官方）
//
//   minBuyout / numAuctions : 48 小时内该物品最近一次扫描的值
//   marketValueRecent       : 近 3 天各次扫描 marketValue 的中位数
//   marketValue             : 近 14 天「每日均值」的中位数
//   historical              : 近 60 天「每日均值」的中位数
//   regionMarketValue / regionHistorical : 区域内各服务器对应值的中位数
//
// 当前实现把窗口内的行读进内存再汇总，数据量大了再改成 SQL 汇总。
const { median } = require('./market');

const DAY = 86400;
const DEFAULTS = { currentWindow: 48 * 3600, recentDays: 3, marketDays: 14, historicalDays: 60 };

/** i:123 -> 123 (TSM 的写法)，其他 itemString 原样 */
function toAppItem(item) {
  const m = /^i:(\d+)$/.exec(item);
  return m ? Number(m[1]) : item;
}

/** 汇总一个服务器: 返回 { items: Map<itemString, 字段>, latestScan } */
function aggregateRealm(db, realmKey, now, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const rows = db
    .prepare(
      `SELECT s.scanned_at, si.item_string, si.min_buyout, si.num_auctions, si.market_value
         FROM scans s JOIN scan_items si ON si.scan_id = s.id
        WHERE s.realm_key = ? AND s.scanned_at >= ?
        ORDER BY s.scanned_at`
    )
    .all(realmKey, now - o.historicalDays * DAY);

  const acc = new Map();
  let latestScan = 0;
  for (const r of rows) {
    const t = r.scanned_at;
    latestScan = Math.max(latestScan, t);
    let a = acc.get(r.item_string);
    if (!a) {
      a = { current: null, days: new Map(), recent: [] };
      acc.set(r.item_string, a);
    }
    if (t >= now - o.currentWindow) a.current = { min: r.min_buyout, num: r.num_auctions };
    if (t >= now - o.recentDays * DAY) a.recent.push(r.market_value);
    const day = Math.floor(t / DAY);
    const d = a.days.get(day) || { sum: 0, n: 0 };
    d.sum += r.market_value;
    d.n += 1;
    a.days.set(day, d);
  }

  const nowDay = Math.floor(now / DAY);
  const items = new Map();
  for (const [item, a] of acc) {
    const daily = [...a.days.entries()].map(([day, d]) => ({ day, value: Math.round(d.sum / d.n) }));
    const marketValue = median(daily.filter((x) => x.day > nowDay - o.marketDays).map((x) => x.value));
    const historical = median(daily.map((x) => x.value));
    items.set(item, {
      current: a.current !== null,
      minBuyout: a.current ? a.current.min : 0,
      numAuctions: a.current ? a.current.num : 0,
      marketValue,
      marketValueRecent: median(a.recent) || marketValue,
      historical,
    });
  }
  return { items, latestScan };
}

/** 汇总一个区域: 区域内所有服务器同一物品的中位数。cache 可传入已算好的服务器结果 */
function aggregateRegion(db, regionKey, now, opts = {}, cache = new Map()) {
  const o = { ...DEFAULTS, ...opts };
  const realms = db
    .prepare('SELECT DISTINCT realm_key FROM scans WHERE region_key = ? AND scanned_at >= ?')
    .all(regionKey, now - o.historicalDays * DAY)
    .map((r) => r.realm_key);

  const market = new Map();
  const hist = new Map();
  let latestScan = 0;
  for (const realmKey of realms) {
    let agg = cache.get(realmKey);
    if (!agg) {
      agg = aggregateRealm(db, realmKey, now, opts);
      cache.set(realmKey, agg);
    }
    latestScan = Math.max(latestScan, agg.latestScan);
    for (const [item, v] of agg.items) {
      if (v.marketValue > 0) (market.get(item) || market.set(item, []).get(item)).push(v.marketValue);
      if (v.historical > 0) (hist.get(item) || hist.set(item, []).get(item)).push(v.historical);
    }
  }
  const items = new Map();
  for (const item of new Set([...market.keys(), ...hist.keys()])) {
    items.set(item, {
      regionMarketValue: median(market.get(item) || []),
      regionHistorical: median(hist.get(item) || []),
    });
  }
  return { items, latestScan };
}

/**
 * 生成 builder.buildAppDataLua 需要的 sets
 * downloadTime 取该范围内最近一次扫描的时间；没有数据时不给(由 builder 使用 lastSync)
 */
function buildSets(db, { realmKey, regionKey, now = Math.floor(Date.now() / 1000), opts = {} }) {
  const cache = new Map();
  const realm = aggregateRealm(db, realmKey, now, opts);
  cache.set(realmKey, realm);
  const region = aggregateRegion(db, regionKey, now, opts, cache);

  const byKey = (a, b) => (String(a[0]) < String(b[0]) ? -1 : 1);
  const data = [];
  const stat = [];
  const histRows = [];
  for (const [item, v] of [...realm.items.entries()].sort(byKey)) {
    const key = toAppItem(item);
    if (v.current) data.push([key, v.minBuyout, v.numAuctions, v.marketValueRecent]);
    if (v.marketValue > 0) stat.push([key, v.marketValue]);
    if (v.historical > 0) histRows.push([key, v.historical]);
  }
  const regionStat = [];
  const regionHist = [];
  for (const [item, v] of [...region.items.entries()].sort(byKey)) {
    const key = toAppItem(item);
    if (v.regionMarketValue > 0) regionStat.push([key, v.regionMarketValue]);
    if (v.regionHistorical > 0) regionHist.push([key, v.regionHistorical]);
  }

  const realmTime = realm.latestScan || undefined;
  const regionTime = region.latestScan || undefined;
  // 说明：我们的扫描来自一次全量快照（C_AuctionHouse.ReplicateItems），
  // 无法区分「商品 / 非商品」，所以同一份数据同时写入两个库：
  // 商品库用区域键（TSM 的商品数据是区域级），非商品库用服务器键。
  return {
    AUCTIONDB_COMMODITY_DATA: { downloadTime: regionTime, rows: data },
    AUCTIONDB_COMMODITY_SCAN_STAT: { downloadTime: regionTime, rows: stat },
    AUCTIONDB_COMMODITY_HISTORICAL: { downloadTime: regionTime, rows: histRows },
    AUCTIONDB_NON_COMMODITY_DATA: { downloadTime: realmTime, rows: data },
    AUCTIONDB_NON_COMMODITY_SCAN_STAT: { downloadTime: realmTime, rows: stat },
    AUCTIONDB_NON_COMMODITY_HISTORICAL: { downloadTime: realmTime, rows: histRows },
    AUCTIONDB_REGION_STAT: { downloadTime: regionTime, rows: regionStat },
    AUCTIONDB_REGION_HISTORICAL: { downloadTime: regionTime, rows: regionHist },
  };
}

module.exports = { DEFAULTS, toAppItem, aggregateRealm, aggregateRegion, buildSets };
