# TSM AppData.lua 格式与 TSM 的读取方式

本文是**生成端**（backend `/api/v1/appdata`）的契约文档：说明 TSM 插件到底怎么读 `AppData.lua`、
哪些地方写错会让 TSM 报错或读不到数据。文中行号对应仓库里自带的插件源码：

- `addon/TradeSkillMaster_AppHelper/TradeSkillMaster_AppHelper.lua`（加载入口）
- `addon/TradeSkillMaster/LibTSMService/Source/AppHelper/AppHelper.lua`（分发/校验）
- `addon/TradeSkillMaster/LibTSMService/Source/AuctionDB/AuctionDB.lua`（解析/解码/入库）
- `addon/TradeSkillMaster_AppHelper/AppData.lua`（**TSM 官方生成的样本，最权威的参考**）

---

## 1. 整体链路

```
AppData.lua（我们生成）
   │ 每行：select(2, ...).LoadData("标签","realm或region",[[ payload ]]) --<标签,键,时间>
   ▼
TradeSkillMaster_AppHelper.lua
   TSM.LoadData(tag, realmOrRegion, data)         → 转发
   ▼
AppHelper.lua  TSM_APPHELPER_LOAD_DATA (108 行)
   ├─ APP_INFO           → loadstring 后校验必需字段（113-136 行）
   ├─ AUCTIONDB_* 标签   → 按作用域存进 private.auctionDBData.{realm|region|commodity|altRealm}（137-158 行）
   └─ 其他标签            → Log.Err("Unknown AppHelper data")（只记日志，不致命）
   ▼
登录事件  AuctionDB.lua  private.HandleLogin (135 行)
   ├─ realm 数据  → LoadRegionRealmAppData(realmData,  ...)   (138 行)
   ├─ region 数据 → LoadRegionRealmAppData(regionData, ...)   (139 行)
   └─ commodity 数据 → LoadRegionRealmAppData(realmData, ...) (140 行)  ← 并进 realmData！
        └─ 每个标签 → LoadAppData (189 行) 解析 → UnpackData (236 行) 解码
   ▼
使用  AuctionDB.GetRealmData / GetRegionData（工具提示、制作成本等）
```

## 2. 标签清单与作用域

| 标签 | 作用域 | 字段 | 备注 |
|---|---|---|---|
| `AUCTIONDB_REGION_HISTORICAL` | 区域 | `itemString, regionHistorical` | 区域历史价 |
| `AUCTIONDB_REGION_STAT` | 区域 | `itemString, regionMarketValue` | 区域市场价 |
| `AUCTIONDB_REGION_SALE` | 区域 | — | 我们没用到 |
| `AUCTIONDB_COMMODITY_HISTORICAL` | 区域 | `itemString, historical` | 官方样本里**为空** |
| `AUCTIONDB_COMMODITY_DATA` | 区域 | `itemString, minBuyout, numAuctions, marketValueRecent` | ⚠️ 见踩坑 1 |
| `AUCTIONDB_COMMODITY_SCAN_STAT` | 区域 | `itemString, marketValue` | ⚠️ 见踩坑 1 |
| `AUCTIONDB_NON_COMMODITY_HISTORICAL` | 服务器 | `itemString, historical` | |
| `AUCTIONDB_NON_COMMODITY_SCAN_STAT` | 服务器 | `itemString, marketValue` | |
| `AUCTIONDB_NON_COMMODITY_DATA` | 服务器 | `itemString, minBuyout, numAuctions, marketValueRecent` | 实时买断/挂单数 |
| `APP_INFO` | `Global` | `version, lastSync, message, news` | 四个键**全部必需** |

**官方样本的实际行序**（我们保持一致）：

```
AUCTIONDB_REGION_HISTORICAL, AUCTIONDB_REGION_STAT, AUCTIONDB_COMMODITY_HISTORICAL,
AUCTIONDB_NON_COMMODITY_HISTORICAL, AUCTIONDB_NON_COMMODITY_SCAN_STAT,
AUCTIONDB_NON_COMMODITY_DATA, APP_INFO
```

作用域的键值：
- 服务器级标签用 **realm 键** = `GetRealmName().."-"..阵营`，例如 `Roleplay PvP-Alliance`
- 区域级/商品标签用 **region 键** = `"Forever-"..GetCVar("Portal")`，例如 `Forever-CN`
- 匹配逻辑：`AppHelper.private.IsCurrentRealm`（416 行，Forever 还额外兼容 `PvP-Alliance` 这种简写）与
  `appDataRegion`（183-211 行，按 `IsForever/IsRetail/IsClassic...` 拼前缀）

## 3. payload 格式（一行里的 `[[...]]`）

```lua
return {downloadTime=1796830140,fields={"itemString","minBuyout","numAuctions","marketValueRecent"},data={{10003,3VO,4,460},{10007,8FS,6,8FS}}}
```

解析规则（`AuctionDB.lua:189-211`）：

1. 用 `strfind(data, ",data={")` 切开 → 前半段补 `}` 作为元数据 `loadstring` 执行
2. `assert(metadata.fields[1] == "itemString")` —— 第一列必须是 `itemString`
3. 数据行用 `gmatch('{\"?([^,\"]+)\"?,(...)}')` 提取
4. **物品键**：纯数字会自动补成 `i:数字`（所以写 `10003` 等价 `"i:10003"`）；非数字要加引号
5. **数值**：32 进制字符串，长度 >6 时拆成「低位 6 字符 + 高位」，解码 `低位 + 高位 × 2^30`（236-260 行）
   —— 我们 `encoder.js` 的 `encodeValue/decodeValue` 与此完全对应

## 4. 踩坑记录

### ⚠️ 坑 1：商品数据不能和非商品写同一批物品（最狠，直接报错）

`AuctionDB.lua:140` 把商品数据**并进 realmData**；`161-187` 的合并逻辑：

```lua
local existing = tbl[next(loadedData.fieldLookup)]
if existing then
    assert(Table.Equal(existing.fieldLookup, loadedData.fieldLookup))
    for itemString, itemData in pairs(loadedData.itemLookup) do
        if existing.itemLookup[itemString] then
            error("Duplicate data for item: "..tostring(itemString))   -- 抛错！
        end
        ...
```

于是：
- 同一物品同时出现在 `NON_COMMODITY_DATA` 和 `COMMODITY_DATA` → **登录时 `Duplicate data for item` 报错**
- 即使物品不同，两边字段集不同 → `assert(Table.Equal(...))` 失败
- 字段在目标表里已存在 → `assert(not tbl[field])` 失败

**教训**：想给商品补价格，必须先按物品类型**拆分**成两套互不重叠的数据；
直接把同一份数据复制两份一定会炸。目前我们的生成器只写 `NON_COMMODITY_*`，商品库留空，
与 TSM 官方样本一致（零售服的商品价本来也不是从 AppData 来的，而是 TSM 自己扫 AH 得到）。

### ⚠️ 坑 2：官方样本缺的标签，不代表不能用
`AUCTIONDB_COMMODITY_DATA` / `COMMODITY_SCAN_STAT` 在官方样本里没有，但 `AppHelper.lua:54-58`
的 `AUCTIONDB_COMMODITY_TAGS` 是认识它们的（只是并入 realmData，见坑 1）。

### ⚠️ 坑 3：未知标签只记日志
`AppHelper.lua:172-173`：不认识的标签只 `Log.Err`，不会中断；所以想「加个自定义标签给自己看」是无效的——
不会被使用，只会刷日志。

### ⚠️ 坑 4：数值必须是 32 进制
直接写十进制（例如 `460`）不会报错，但会被当成 base32 解出 `460₃₂ = 4600`（数值放大 10 倍），价格全错。
必须走 `encodeValue`。

### ⚠️ 坑 5：payload 里不能出现 `]]`
整段数据放在 Lua 长字符串 `[[ ... ]]` 里，值里一旦出现 `]]` 会截断。`encoder.js` 已做检查并抛错。

### ⚠️ 坑 6：`APP_INFO` 四个键缺一不可
`AppHelper.lua:43` 定义必需键 `version, lastSync, message, news`，缺任何一个都会 `assert` 失败。
`news` 必须是数组（哪怕空表），因为 128 行会 `ipairs` 它。

### ⚠️ 坑 7：重复标签会被拒
`StoreAuctionDBData`（403 行）发现同一作用域下同标签重复出现会 `Log.Err("Duplicate AuctionDB ...")` 并丢弃，
所以每个标签一个文件里只能出现一次。

## 5. 生成端自查清单

发布 `AppData.lua` 前建议跑一遍：

- [ ] 7 行、顺序与官方样本一致
- [ ] 每行 `fields[1] == "itemString"`，字段名与本文表格一致
- [ ] 物品键：纯数字裸写、其他加引号，且不含 `, " } ]`
- [ ] 数值全部经 `encodeValue`（32 进制 / 2^30 拆分）
- [ ] `APP_INFO` 含 `version/lastSync/message/news`
- [ ] realm 键 = `GetRealmName().."-"..阵营`，region 键 = `"Forever-"..Portal`
- [ ] 商品库与非商品库的物品**互不重叠**（目前商品库为空）

## 6. 如何确认 TSM 真的读进去了

1. 数据文件写入：`<版本目录>\Interface\AddOns\TradeSkillMaster_AppHelper\AppData.lua`
2. 进游戏 `/reload` 或重登
3. 若读取成功，游戏会生成：
   `_forever_\WTF\Account\<账号>\SavedVariables\TradeSkillMaster_AppHelperDB.lua`
   —— 这个文件出现即代表 TSM 已消费数据（`AppHelper.private.SaveAppData` 写盘）
4. 失败排查：TSM 聊天框会打印 `Unknown AppHelper data` / `Duplicate data for item` 等错误；
   也可以用 `/tsm` 打开设置看 AppHelper 状态

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-09 | 初版；记录「商品/非商品不能重复写」踩坑（曾导致 TSM 会抛 Duplicate data，已回滚） |