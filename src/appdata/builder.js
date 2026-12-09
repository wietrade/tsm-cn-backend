'use strict';
// AppData.lua 生成器（我们自己构造的文件，用来替代 TSM App 的下发功能）
// 输出格式与 TSM App 生成的 AppData.lua 一致，每行:
//   select(2, ...).LoadData("标签","服务器或区域",[[数据]]) --<标签,服务器或区域,时间>
const { buildPayload } = require('./encoder');

// 每个标签的作用范围和字段，字段名来自 TSM 自带的 AppData.lua 样本
// scope=realm 用服务器键(如 PvP-Alliance)，scope=region 用区域键(如 Forever-TW)
const TAG_DEFS = [
  // 商品（可堆叠：草药/矿石/布料等）在 TSM 里是区域级数据
  { tag: 'AUCTIONDB_COMMODITY_DATA', scope: 'region', fields: ['minBuyout', 'numAuctions', 'marketValueRecent'] },
  { tag: 'AUCTIONDB_COMMODITY_SCAN_STAT', scope: 'region', fields: ['marketValue'] },
  { tag: 'AUCTIONDB_COMMODITY_HISTORICAL', scope: 'region', fields: ['historical'] },
  // 非商品（装备/消耗品等）是服务器级数据
  { tag: 'AUCTIONDB_NON_COMMODITY_DATA', scope: 'realm', fields: ['minBuyout', 'numAuctions', 'marketValueRecent'] },
  { tag: 'AUCTIONDB_NON_COMMODITY_SCAN_STAT', scope: 'realm', fields: ['marketValue'] },
  { tag: 'AUCTIONDB_NON_COMMODITY_HISTORICAL', scope: 'realm', fields: ['historical'] },
  { tag: 'AUCTIONDB_REGION_STAT', scope: 'region', fields: ['regionMarketValue'] },
  { tag: 'AUCTIONDB_REGION_HISTORICAL', scope: 'region', fields: ['regionHistorical'] },
];

function loadLine(tag, key, payload, stamp) {
  return `select(2, ...).LoadData(${JSON.stringify(tag)},${JSON.stringify(key)},[[${payload}]]) --<${tag},${key},${stamp}>`;
}

/**
 * 生成完整的 AppData.lua 文本
 * @param {object} opt
 * @param {string} opt.realmKey   服务器键，必须和插件里 IsCurrentRealm 能匹配的名字一致
 * @param {string} opt.regionKey  区域键，必须等于插件的 appDataRegion
 * @param {number} opt.lastSync   当前同步时间(unix 秒)，插件要求登录时距今不超过 1 小时
 * @param {string} [opt.appVersion]
 * @param {Object<string,{downloadTime:number, rows:Array}>} [opt.sets]  按标签名给出数据，缺省则输出空数据
 */
function buildAppDataLua({ realmKey, regionKey, lastSync, appVersion = '1.0.16', sets = {} }) {
  if (!realmKey || !regionKey) throw new Error('realmKey 和 regionKey 必填');
  if (!Number.isFinite(lastSync)) throw new Error('lastSync 必须是数字');
  const lines = [];
  for (const def of TAG_DEFS) {
    const set = sets[def.tag] || {};
    const downloadTime = Math.floor(set.downloadTime || lastSync);
    const payload = buildPayload({ downloadTime, fields: def.fields, rows: set.rows || [] });
    const key = def.scope === 'realm' ? realmKey : regionKey;
    lines.push(loadLine(def.tag, key, payload, downloadTime));
  }
  const sync = Math.floor(lastSync);
  const info = `return {version=${JSON.stringify(appVersion)},lastSync=${sync},message={id=0,msg=""},news={}}`;
  lines.push(loadLine('APP_INFO', 'Global', info, sync));
  return lines.join('\n') + '\n';
}

module.exports = { TAG_DEFS, buildAppDataLua };
