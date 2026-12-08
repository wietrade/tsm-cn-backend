'use strict';
// TSM AppData 编码器（我们自己构造的文件，不属于 TSM 插件）
// 格式依据 TradeSkillMaster/LibTSMService/Source/AuctionDB/AuctionDB.lua 的 LoadAppData / UnpackData
//
// 数据字符串结构:
//   return {downloadTime=<unix>,fields={"itemString","字段1",...},data={{物品,值1,...},...}}
// 数值用 32 进制; 超过 6 位的拆成高位+低 6 位(插件用 2^30 合并, 避开 32 位限制)

const TWO30 = 2 ** 30;
const DATA_MARK = ',data={';

/** 把非负整数编码成 TSM 的 32 进制格式 */
function encodeValue(v) {
  const n = Math.max(0, Math.floor(Number(v) || 0));
  // TSM 自己输出的是大写字母，保持一致(插件解析时大小写都接受)
  if (n < TWO30) return n.toString(32).toUpperCase();
  const upper = Math.floor(n / TWO30);
  const lower = n % TWO30;
  return upper.toString(32).toUpperCase() + lower.toString(32).toUpperCase().padStart(6, '0');
}

/** 与插件 UnpackData 一致的解码 */
function decodeValue(s) {
  if (s.length > 6) {
    const lower = parseInt(s.slice(-6), 32);
    const upper = parseInt(s.slice(0, -6), 32);
    return lower + upper * TWO30;
  }
  return parseInt(s, 32);
}

/** 纯数字物品 ID 直接写数字(插件会补成 i:ID), 其他 itemString 加引号 */
function encodeItemKey(item) {
  const s = String(item);
  if (/^\d+$/.test(s)) return s;
  if (/[,"}\]]/.test(s)) throw new Error('非法 itemString: ' + s);
  return JSON.stringify(s);
}

/**
 * 生成一个 AUCTIONDB_* 数据字符串
 * @param {{downloadTime:number, fields:string[], rows:Array<Array<string|number>>}} opt
 *   rows 每行: [物品, 值1, 值2, ...], 值的个数必须等于 fields 的个数
 */
function buildPayload({ downloadTime, fields, rows }) {
  if (!Array.isArray(fields) || fields.length === 0) throw new Error('fields 不能为空');
  const body = rows.map((r) => {
    if (r.length - 1 !== fields.length) {
      throw new Error('字段数不匹配: ' + JSON.stringify(r));
    }
    return '{' + [encodeItemKey(r[0]), ...r.slice(1).map(encodeValue)].join(',') + '}';
  }).join(',');
  const fieldStr = ['itemString', ...fields].map((f) => JSON.stringify(f)).join(',');
  const payload = `return {downloadTime=${Math.floor(downloadTime)},fields={${fieldStr}}${DATA_MARK}${body}}}`;
  if (payload.includes(']]')) throw new Error('数据中含有 ]]，无法放进 Lua 长字符串');
  return payload;
}

/** 按插件的解析方式反向解析, 用于自检和测试 */
function decodePayload(payload) {
  const idx = payload.indexOf(DATA_MARK);
  if (idx < 0) throw new Error('缺少 data 段');
  const meta = payload.slice(0, idx);
  const dt = /downloadTime=(\d+)/.exec(meta);
  const fm = /fields=\{([^}]*)\}/.exec(meta);
  if (!dt || !fm) throw new Error('元数据无效');
  const fields = fm[1].split(',').map((s) => s.replace(/"/g, ''));
  if (fields[0] !== 'itemString') throw new Error('第一个字段必须是 itemString');
  const itemData = payload.slice(idx + DATA_MARK.length, -2);
  const rows = [];
  const re = /\{"?([^,"]+)"?,([^}]+)\}/g;
  let m;
  while ((m = re.exec(itemData)) !== null) {
    const item = /^\d+$/.test(m[1]) ? 'i:' + m[1] : m[1];
    rows.push([item, ...m[2].split(',').map(decodeValue)]);
  }
  return { downloadTime: Number(dt[1]), fields: fields.slice(1), rows };
}

module.exports = { encodeValue, decodeValue, encodeItemKey, buildPayload, decodePayload };
