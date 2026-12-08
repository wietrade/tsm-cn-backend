'use strict';
// 运行: node test/market.test.js (在 backend 目录下)
const assert = require('assert');
const { normalize, summarize, median } = require('../src/aggregate/market');

// 单个价格
assert.deepStrictEqual(summarize([[100, 1]]), { minBuyout: 100, numAuctions: 1, marketValue: 100 });

// 非法数据被过滤；全部非法时返回 null
assert.strictEqual(summarize([]), null);
assert.strictEqual(summarize(null), null);
assert.strictEqual(summarize([[0, 5], [-1, 2], ['x', 1]]), null);

// 同价合并、乱序输入被排序、数量缺省为 1
assert.deepStrictEqual(normalize([[300, 2], [100], [300, 1], [200, 4]]), [[100, 1], [200, 4], [300, 3]]);

// 一堆低价 + 一个天价：只看最便宜的 15%，天价不影响结果
assert.deepStrictEqual(summarize([[100, 10], [100000, 1]]), { minBuyout: 100, numAuctions: 11, marketValue: 100 });

// 阶梯价：取最便宜的 3 件
assert.strictEqual(summarize([[100, 5], [120, 5], [500, 10]]).marketValue, 100);

// 最便宜的一档里混进一个离群价格(5000)，应被去掉，结果是 100
const withOutlier = summarize([[100, 3], [5000, 1], [6000, 20]]);
assert.strictEqual(withOutlier.minBuyout, 100);
assert.strictEqual(withOutlier.numAuctions, 24);
assert.strictEqual(withOutlier.marketValue, 100);

// 价格比较接近时，平均值落在两者之间
const close = summarize([[100, 1], [110, 1], [120, 1], [130, 1], [140, 1], [150, 1], [160, 1]]);
assert.strictEqual(close.minBuyout, 100);
assert.ok(close.marketValue >= 100 && close.marketValue <= 110, 'marketValue=' + close.marketValue);

// 中位数
assert.strictEqual(median([]), 0);
assert.strictEqual(median([3, 1, 2]), 2);
assert.strictEqual(median([1, 2, 3, 4]), 3);
assert.strictEqual(median([0, NaN, 5]), 5);

console.log('market tests OK');
