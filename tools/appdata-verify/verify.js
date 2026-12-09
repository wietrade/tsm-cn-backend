#!/usr/bin/env node
'use strict';

/**
 * 用 TSM 自己的 Lua 代码验证一份 AppData.lua 能不能被正确读取。
 *
 * 做法：从 ../../../addon 里逐字抽取 TSM 的真实函数（不改逻辑），在 fengari（Lua 5.3）
 * 里配合 WoW 全局函数 shim 跑一遍：加载文件 → 按标签归类 → 登录时合并 → 解码抽查。
 *
 *   npm install            # 只装 fengari
 *   node verify.js --appdata "D:\...\TradeSkillMaster_AppHelper\AppData.lua"
 *
 * 参数：
 *   --appdata <path>   要验证的 AppData.lua（必填）
 *   --addon <path>     TSM 插件目录，默认仓库里的 addon/
 *   --realm <name>     角色所在服务器，默认 "Roleplay PvP"
 *   --faction <name>   阵营，默认 "Alliance"
 *   --portal <name>    GetCVar("Portal")，默认 "CN"（国服 Forever）
 *
 * 退出码：0 全部断言通过；1 有断言失败。
 */

const fs = require('fs');
const path = require('path');
const { lua, lauxlib, lualib, to_luastring } = require('fengari');

function parseArgs(argv) {
  const opts = {
    addon: path.resolve(__dirname, '..', '..', '..', 'addon'),
    realm: 'Roleplay PvP',
    faction: 'Alliance',
    portal: 'CN',
    appdata: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} 缺少参数值`);
      return argv[i];
    };
    if (arg === '--appdata') opts.appdata = path.resolve(next());
    else if (arg === '--addon') opts.addon = path.resolve(next());
    else if (arg === '--realm') opts.realm = next();
    else if (arg === '--faction') opts.faction = next();
    else if (arg === '--portal') opts.portal = next();
    else if (arg === '--help' || arg === '-h') {
      console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]);
      process.exit(0);
    } else throw new Error(`未知参数 ${arg}`);
  }
  if (!opts.appdata) throw new Error('缺少 --appdata');
  return opts;
}

function readSource(file) {
  if (!fs.existsSync(file)) throw new Error(`找不到 TSM 源码：${file}`);
  return fs.readFileSync(file, 'utf8');
}

/** 抽取一段 Lua：从 startMarker 起，到其后第一个行首的 end / } 为止（含） */
function cut(src, startMarker, endMarker = '\nend', file = '') {
  const start = src.indexOf(startMarker);
  if (start < 0) throw new Error(`${file}: 找不到 ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  if (end < 0) throw new Error(`${file}: ${startMarker} 之后没找到 ${JSON.stringify(endMarker)}`);
  return src.slice(start, end + endMarker.length);
}

/** 抽取表定义：从 `local X = {` 到其后第一个行首 `}` */
function cutTable(src, name, file) {
  return cut(src, `local ${name} = {`, '\n}', file);
}

const SHIMS = String.raw`
-- ---------- WoW(Lua 5.1) 全局函数 shim ----------
strfind = string.find
strmatch = string.match
gmatch = string.gmatch
strsub = string.sub
strlower = string.lower
strupper = string.upper
gsub = string.gsub
strformat = string.format
loadstring = load
tinsert = table.insert
max = math.max
-- WoW 的 strsplit 返回多个值（不是 table）；TSM 用 {strsplit(...)} 收集
function strsplit(sep, s)
	if not s or s == "" then return nil end
	local out = {}
	local pos = 1
	while true do
		local a, b = string.find(s, sep, pos, true)
		if not a then
			out[#out + 1] = string.sub(s, pos)
			break
		end
		out[#out + 1] = string.sub(s, pos, a - 1)
		pos = b + 1
	end
	return table.unpack(out)
end

Table = { Count = function(t) local n = 0 for _ in pairs(t) do n = n + 1 end return n end }
`;

/** 环境 stub：只替代 WoW API，取真实的 realm / faction / portal */
function buildEnvShims(opts) {
  return String.raw`
REALM = ${JSON.stringify(opts.realm)}
FACTION = ${JSON.stringify(opts.faction)}
PORTAL = ${JSON.stringify(opts.portal)}

-- 全局，因为 TSM 片段是单独 loadstring 出来的 chunk
logLines = {}
Log = {
	Err = function(fmt, ...) logLines[#logLines + 1] = "ERR  "..string.format(fmt, ...) end,
	Info = function(fmt, ...) logLines[#logLines + 1] = "INFO "..string.format(fmt, ...) end,
}
TimeFormat = { Duration = function(n) return tostring(n) end }
-- 国服 Forever：IsForever 为真，其余版本为假
LibTSMService = {
	IsForever = function() return true end,
	IsRetail = function() return false end,
	IsVanillaClassic = function() return false end,
	IsBCClassic = function() return false end,
	IsMistsClassic = function() return false end,
	GetTime = function() return os.time() end,
}
SessionInfo = {
	GetRealmName = function() return REALM end,
	GetFactionName = function() return FACTION end,
	IsHardcore = function() return false end,
	IsSeasonOfDiscovery = function() return false end,
}
RealmInfo = { GetRegion = function() return PORTAL end }
`;
}

/** 用 TSM 源码原文拼出可执行的 Lua 片段 */
function buildTsmParts(addon) {
  const appHelperPath = path.join(addon, 'TradeSkillMaster', 'LibTSMService', 'Source', 'AppHelper', 'AppHelper.lua');
  const auctionDbPath = path.join(addon, 'TradeSkillMaster', 'LibTSMService', 'Source', 'AuctionDB', 'AuctionDB.lua');
  const tablePath = path.join(addon, 'TradeSkillMaster', 'LibTSMUtil', 'Source', 'Lua', 'Table.lua');

  const appHelper = readSource(appHelperPath);
  const auctionDb = readSource(auctionDbPath);
  const tableSrc = readSource(tablePath);

  // AppHelper:OnModuleLoad 里的 region 推导（去掉包装行和 Lifecycle 注册）
  const moduleLoad = cut(appHelper, 'AppHelper:OnModuleLoad(function()', '\nend)', appHelperPath);
  const moduleLoadBody = moduleLoad
    .split('\n')
    .slice(1, -1)
    .filter((line) => !/Lifecycle\.RegisterCallback/.test(line))
    .join('\n');

  return [
    '-- ---- 以下函数体逐字取自 TSM 源码 ----',
    cut(tableSrc, 'function Table.Equal(', '\nend', tablePath),
    'local APPHELPER = {}',
    'do',
    'local private = {',
    '\taltAuctionDBRealm = nil, addonRegion = nil, appDataRegion = nil, appInfo = nil,',
    '\tauctionDBData = nil, shoppingData = nil, altRealms = {}, groupImports = {},',
    '\tLoadGroupImports = function() end,',
    '}',
    'local APP_INFO_REQUIRED_KEYS = { "version", "lastSync", "message", "news" }',
    cutTable(appHelper, 'AUCTIONDB_REALM_TAGS', appHelperPath),
    cutTable(appHelper, 'AUCTIONDB_REGION_TAGS', appHelperPath),
    cutTable(appHelper, 'AUCTIONDB_COMMODITY_TAGS', appHelperPath),
    cut(appHelper, 'function private.StoreAuctionDBData(', '\nend', appHelperPath),
    cut(appHelper, 'function private.SanitizedRealmName(', '\nend', appHelperPath),
    cut(appHelper, 'function private.IsRealm(', '\nend', appHelperPath),
    cut(appHelper, 'function private.IsCurrentRealm(', '\nend', appHelperPath),
    cut(appHelper, 'function TSM_APPHELPER_LOAD_DATA(', '\nend', appHelperPath),
    'local function ResolveAppDataRegion()',
    moduleLoadBody,
    'end',
    'ResolveAppDataRegion()',
    'APPHELPER.private = private',
    'end',
    'local AUCTIONDB = {}',
    'do',
    'local private = { realmData = {}, regionData = {}, altRealmData = {}, dataLoadCallback = nil }',
    cutTable(auctionDb, 'UPDATE_TIME_KEYS', auctionDbPath),
    cut(auctionDb, 'function private.LoadRegionRealmAppData(', '\nend', auctionDbPath),
    cut(auctionDb, 'function private.LoadAppData(', '\nend', auctionDbPath),
    cut(auctionDb, 'function private.UnpackData(', '\nend', auctionDbPath),
    'AUCTIONDB.private = private',
    'end',
    'return { AppHelper = APPHELPER, AuctionDB = AUCTIONDB, logLines = logLines }',
  ].join('\n');
}

const HARNESS = String.raw`
local TSM = assert(assert(loadstring(TSM_PARTS, "tsm-parts"))())
local APPH, ADB = TSM.AppHelper, TSM.AuctionDB
local private = APPH.private
local logLines = TSM.logLines
local failures = {}
local function check(cond, msg)
	if cond then
		print("  [OK]   "..msg)
	else
		print("  [FAIL] "..msg)
		failures[#failures + 1] = msg
	end
end

print("== 1. 环境键值（AppHelper.lua 原文执行）==")
print("  realm="..REALM.." faction="..FACTION.." portal="..PORTAL)
print("  appDataRegion = "..tostring(private.appDataRegion))
check(private.appDataRegion ~= nil, "appDataRegion 已推导")
check(private.IsCurrentRealm(REALM.."-"..FACTION), "IsCurrentRealm("..REALM.."-"..FACTION..") = true")
local shortParts = {strsplit(" ", REALM)}
if #shortParts > 1 then
	local short = shortParts[#shortParts].."-"..FACTION
	print("  缩短服务器名再匹配 "..short.." = "..tostring(private.IsCurrentRealm(short)))
end

print("\n== 2. 加载 AppData.lua（LoadData -> TSM_APPHELPER_LOAD_DATA）==")
local seenTags = {}
local loader = { LoadData = function(tag, key, data)
	seenTags[#seenTags + 1] = tag.."@"..key
	return TSM_APPHELPER_LOAD_DATA(tag, key, data)
end }
local chunk, cerr = loadstring(APPDATA_SRC, "AppData.lua")
check(chunk ~= nil, "文件可编译 "..tostring(cerr or ""))
if not chunk then os.exit(1) end
local ok, err = pcall(chunk, nil, loader)
check(ok, "文件执行无报错 "..tostring(err or ""))
if not ok then os.exit(1) end
print("  LoadData 调用 "..#seenTags.." 次")

local abd = private.auctionDBData
check(abd ~= nil, "auctionDBData 已填充（否则所有标签都被丢弃）")
if not abd then os.exit(1) end
local function tagList(t)
	local o = {}
	for k in pairs(t) do o[#o + 1] = k end
	table.sort(o)
	return o
end
local realmTags, regionTags, commodityTags = tagList(abd.realm), tagList(abd.region), tagList(abd.commodity)
print("\n== 3. 标签归类 ==")
print("  realm     : "..(#realmTags > 0 and table.concat(realmTags, ", ") or "(none)"))
print("  region    : "..(#regionTags > 0 and table.concat(regionTags, ", ") or "(none)"))
print("  commodity : "..(#commodityTags > 0 and table.concat(commodityTags, ", ") or "(none)"))
local altRealms = tagList(abd.altRealm)
print("  alt realm : "..(#altRealms > 0 and table.concat(altRealms, ", ") or "(none)"))
local ignored = 0
for _, line in ipairs(logLines) do
	if line:find("Ignoring", 1, true) then ignored = ignored + 1 end
end
print("  被忽略的标签数: "..ignored)
check(#realmTags > 0, "至少有 realm 数据（否则游戏里看不到价格）")
check(#regionTags > 0, "至少有 region 数据")
check(ignored == 0, "没有标签因 realm/region 键不匹配被丢弃")

print("\n== 4. 登录合并 + 解码（AuctionDB.lua 原文执行）==")
local realmData, regionData = {}, {}
local ok2, err2 = pcall(function()
	ADB.private.LoadRegionRealmAppData(realmData, abd.realm)
	ADB.private.LoadRegionRealmAppData(regionData, abd.region)
	ADB.private.LoadRegionRealmAppData(realmData, abd.commodity)
end)
check(ok2, "合并无报错 "..tostring(err2 or ""))
if not ok2 then os.exit(1) end
local function fields(t)
	local o = {}
	for k in pairs(t) do o[#o + 1] = k end
	table.sort(o)
	return o
end
local realmFields = fields(realmData)
print("  realmData 字段 : "..(#realmFields > 0 and table.concat(realmFields, ", ") or "(none)"))
print("  regionData 字段: "..table.concat(fields(regionData), ", "))
for _, f in ipairs(realmFields) do
	print(string.format("    realm.%-18s items=%-6d fieldIndex=%s", f, Table.Count(realmData[f].itemLookup), tostring(realmData[f].fieldLookup[f])))
end
for _, f in ipairs(fields(regionData)) do
	print(string.format("    region.%-17s items=%-6d fieldIndex=%s", f, Table.Count(regionData[f].itemLookup), tostring(regionData[f].fieldLookup[f])))
end
check(realmData.minBuyout ~= nil or realmData.marketValue ~= nil or realmData.historical ~= nil, "realmData 至少有一个可用于估价的字段")

print("\n== 5. 解码抽查（每个字段取一个物品，UnpackData 原文）==")
local function sample(fname)
	local d = realmData[fname] or regionData[fname]
	if not d then return end
	for item, raw in pairs(d.itemLookup) do
		local arr = ADB.private.UnpackData(d, item)
		local out = {}
		for i = 1, #arr do out[#out + 1] = tostring(arr[i]) end
		print(string.format("  %-18s %-10s 原值=%s 解出={%s}", fname, item, type(raw) == "string" and ("'"..raw.."'") or "<已解码>", table.concat(out, ", ")))
		return
	end
end
for _, f in ipairs({ "minBuyout", "numAuctions", "marketValueRecent", "marketValue", "historical", "regionHistorical", "regionMarketValue" }) do sample(f) end

print("\n== 6. 反例：把同一批物品再写进 commodity ==")
local fake = { realm = abd.realm, commodity = {} }
for tag, data in pairs(abd.realm) do fake.commodity[tag] = data end
local rd = {}
local ok3, err3 = pcall(function()
	ADB.private.LoadRegionRealmAppData(rd, fake.realm)
	ADB.private.LoadRegionRealmAppData(rd, fake.commodity)
end)
print("  结果: "..(ok3 and "没报错（该批物品与商品库字段不冲突）" or tostring(err3)))
check(not ok3, "重复投递同一批物品会被 TSM 拒绝（Duplicate data for item）")

if #failures > 0 then
	print("\n结论：有 "..#failures.." 项检查失败")
	os.exit(1)
end
print("\n结论：全部检查通过，这份 AppData.lua 可以被 TSM 正确读取")
`;

function luaLongString(text) {
  let level = 0;
  while (text.includes(`]${'='.repeat(level)}]`)) level += 1;
  const eq = '='.repeat(level);
  return `[${eq}[${text}]${eq}]`;
}

function runLua(parts, appdataSrc, appdataPath, opts) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);

  const program = [
    'loadstring = loadstring or load',
    'unpack = unpack or table.unpack',
    'math.pow = math.pow or function(a, b) return a ^ b end',
    SHIMS,
    buildEnvShims(opts),
    `TSM_PARTS = ${luaLongString(parts)}`,
    `APPDATA_SRC = ${luaLongString(appdataSrc)}`,
    `APPDATA_PATH = ${JSON.stringify(appdataPath)}`,
    HARNESS,
  ].join('\n');

  if (lauxlib.luaL_loadstring(L, to_luastring(program)) !== lua.LUA_OK) {
    throw new Error('Lua 编译失败：' + lua.lua_tojsstring(L, -1));
  }
  const status = lua.lua_pcall(L, 0, 0, 0);
  if (status !== lua.LUA_OK) {
    console.error('Lua 运行出错：' + lua.lua_tojsstring(L, -1));
  }
  lua.lua_close(L);
  return status === lua.LUA_OK ? 0 : 1;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const appdataSrc = fs.readFileSync(opts.appdata, 'utf8');
  console.log(`验证文件: ${opts.appdata} (${Buffer.byteLength(appdataSrc)} bytes)`);
  console.log(`TSM 源码: ${opts.addon}\n`);
  const parts = buildTsmParts(opts.addon);
  process.exit(runLua(parts, appdataSrc, opts.appdata, opts));
}

try {
  main();
} catch (err) {
  console.error('错误：' + err.message);
  process.exit(1);
}
