'use strict';
// 价格算法（我们自己的实现，不属于 TSM）
// 思路参考 TSM 的 AuctionDB：只看最便宜的一档，去掉离群的高价；数值不保证与官方一致。
//
// 输入: 一次扫描里某个物品的价格点 [[单价, 数量], ...]，单价单位是铜币

const LOW_FRACTION = 0.15; // 取最便宜的 15% (按件数)，至少 1 件
const SIGMA = 1.5; // 超过 平均值 + 1.5 倍标准差 的价格视为离群

/** 过滤非法值、合并同价、按价格升序，返回 [[price, qty], ...] */
function normalize(points) {
  const merged = new Map();
  for (const p of points || []) {
    const price = Math.floor(Number(p[0]));
    const qty = Math.floor(Number(p.length > 1 ? p[1] : 1));
    if (!(price > 0) || !(qty > 0)) continue;
    merged.set(price, (merged.get(price) || 0) + qty);
  }
  return [...merged.entries()].sort((a, b) => a[0] - b[0]);
}

/** 按数量加权的平均值和标准差 */
function weightedStats(pairs) {
  let total = 0;
  let sum = 0;
  for (const [price, qty] of pairs) {
    total += qty;
    sum += price * qty;
  }
  const mean = sum / total;
  let variance = 0;
  for (const [price, qty] of pairs) variance += qty * (price - mean) ** 2;
  return { mean, std: Math.sqrt(variance / total), total };
}

/**
 * 汇总一次扫描里某个物品
 * @returns {{minBuyout:number, numAuctions:number, marketValue:number}|null} 没有有效价格时返回 null
 */
function summarize(points) {
  const list = normalize(points);
  if (list.length === 0) return null;
  const total = list.reduce((s, [, q]) => s + q, 0);

  // 取最便宜的 take 件
  let remain = Math.max(1, Math.ceil(total * LOW_FRACTION));
  const lowest = [];
  for (const [price, qty] of list) {
    if (remain <= 0) break;
    const q = Math.min(qty, remain);
    lowest.push([price, q]);
    remain -= q;
  }

  // 去掉离群值，但最低价一定保留
  const { mean, std } = weightedStats(lowest);
  const kept = lowest.filter(([price]) => price <= mean + SIGMA * std);
  const used = kept.length > 0 ? kept : [lowest[0]];

  return {
    minBuyout: list[0][0],
    numAuctions: total,
    marketValue: Math.round(weightedStats(used).mean),
  };
}

/** 中位数(偶数个时取中间两个的平均并取整)；空数组返回 0 */
function median(values) {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return 0;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

module.exports = { LOW_FRACTION, SIGMA, normalize, weightedStats, summarize, median };
