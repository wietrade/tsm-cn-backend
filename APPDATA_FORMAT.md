# TSM AppData.lua 格式与 TSM 的读取方式

本文是**生成端**（backend `/api/v1/appdata`）的契约文档：说明 TSM 插件到底怎么读 `AppData.lua`、
哪些地方写错会让 TSM 报错或读不到数据。文中行号对应仓库里自带的插件源码：

- `addon/TradeSkillMaster_AppHelper/TradeSkillMaster_AppHelper.lua`（加载入口）
- `addon/TradeSkillMaster/LibTSMService/Source/AppHelper/AppHelper.lua`（分发/校验）
- `addon/TradeSkillMaster/LibTSMService/Source/AuctionDB/AuctionDB.lua`（解析/解码/入库）
- `addon/TradeSkillMaster_AppHelper/AppData.lua`（**TSM 官方生成的样本，最权威的参考**）

> 端到端的完整链路（扫描 → 上传 → 聚合 → 下载 → TSM 读取）见 [DATA_PIPELINE.md](DATA_PIPELINE.md)；
> 本文只讲最后一环：**文件长什么样、TSM 怎么读**。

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

### 2.1 全部标签与字段（含我们没用的）

| 标签 | 作用域 | 字段 | 备注 |
|---|---|---|---|
| `AUCTIONDB_REGION_HISTORICAL` | 区域 | `itemString, regionHistorical` | 区域历史价 |
| `AUCTIONDB_REGION_STAT` | 区域 | `itemString, regionMarketValue` | 区域市场价 |
| `AUCTIONDB_REGION_SALE` | 区域 | — | 我们没用到 |
| `AUCTIONDB_COMMODITY_HISTORICAL` | 区域 | `itemString, historical` | 官方样本里**有这一行但 data 为空**，实测确认字段就是 `historical` |
| `AUCTIONDB_COMMODITY_DATA` | 区域 | `itemString, minBuyout, numAuctions, marketValueRecent`（推断，官方样本无此行） | ⚠️ 见踩坑 1 |
| `AUCTIONDB_COMMODITY_SCAN_STAT` | 区域 | `itemString, marketValue`（推断，官方样本无此行） | ⚠️ 见踩坑 1 |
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

### 2.2 我们文件里这 7 行各自的作用

以 2026-12-10 生成的那份（302,221 字节）为例：第 1、2、4、5、6 行各 4629 个物品，第 3 行为空，第 7 行是元信息。

| # | 标签 | 作用域键 | 字段 | TSM 里的消费点 | 我们写入 | 缺失 / 为空的后果 |
|---|---|---|---|---|---|---|
| 1 | `AUCTIONDB_REGION_HISTORICAL` | `Forever-CN` | `regionHistorical` | 价格源 `DBRegionHistorical`（工具提示「区域历史价」） | 区域内各服 `historical` 的中位数 | 「区域历史价」和 `DBRegionHistorical` 全空 |
| 2 | `AUCTIONDB_REGION_STAT` | `Forever-CN` | `regionMarketValue` | `DBRegionMarketAvg`（工具提示「区域市场均价」+ 趋势箭头） | 区域内各服 `marketValue` 的中位数 | 「区域市场均价」整行消失 |
| 3 | `AUCTIONDB_COMMODITY_HISTORICAL` | `Forever-CN` | `historical` | 零售服“全区商品”历史价；登录时**并入 realmData** | **空行**（`data={}`），与官方样本一致 | 无影响（我们也只写非商品数据）；但删行会让结构与官方样本不一致 |
| 4 | `AUCTIONDB_NON_COMMODITY_HISTORICAL` | `Roleplay PvP-Alliance` | `historical` | `DBHistorical`（工具提示「历史价」），并给 `DBMarket` 提供趋势对比 | 60 天「每日均值」中位数 | 「历史价」消失、趋势箭头失效 |
| 5 | `AUCTIONDB_NON_COMMODITY_SCAN_STAT` | `Roleplay PvP-Alliance` | `marketValue` | `DBMarket`（工具提示「市场价格」） | 14 天「每日均值」中位数 | 「市场价格」消失，制造成本/购物大面积失效 |
| 6 | `AUCTIONDB_NON_COMMODITY_DATA` | `Roleplay PvP-Alliance` | `minBuyout, numAuctions, marketValueRecent` | `DBMinBuyout`（「最低一口价」）、`DBNumAuctions`（「N 个拍卖」）、`DBRecent`（「近期价」） | 48h 内最近一次扫描的买断价 / 挂单数 / 近 3 天中位数 | 「最低一口价」「N 个拍卖」消失 |
| 7 | `APP_INFO` | `Global` | `version, lastSync, message, news` | 不参与计价：判定数据新旧（`lastSync` ≤ 1 小时）、公告弹窗 | `version="1.0.16"`、`lastSync=响应时间`、`message={id=0,msg=""}`、`news={}` | 整个 AppData 被判为「没数据」，弹「缺少桌面程序信息」 |

**价格源与字段的对应**（`AuctionDBConfig.lua:38-50`，全部读 `realmData` / `regionData`）：

| 价格源 | 字段 | 来自第几行 |
|---|---|---|
| `DBMarket` | `realmData.marketValue` | 5 |
| `DBMinBuyout` | `realmData.minBuyout` | 6 |
| `DBRecent` | `realmData.marketValueRecent` | 6 |
| `DBHistorical` | `realmData.historical` | 4 |
| `DBNumAuctions` | `realmData.numAuctions` | 6 |
| `DBRegionMarketAvg` | `regionData.regionMarketValue` | 2 |
| `DBRegionHistorical` | `regionData.regionHistorical` | 1 |
| `DBAltMarket` / `DBAltMinBuyout` / … | `altRealmData.*` | 无（我们没有其它服务器数据） |

工具提示的行（`LibTSMApp/Source/Tooltip/Internal/AuctionDB.lua:77-197`）：
「最低一口价」→`DBMinBuyout`、「近期价」→`DBRecent`、「市场价格」→`DBMarket`（趋势用 `DBHistorical`）、
「历史价」→`DBHistorical`、「区域市场均价」→`DBRegionMarketAvg`（趋势用 `DBRegionHistorical`）、
「N 个拍卖（X 之前）」→`DBNumAuctions` + 数据时间（`GetAppDataUpdateTimes()` 取 `UPDATE_TIME_KEYS`
里那几个标签 `downloadTime` 的最大值，`AuctionDB.lua:26-32`）。

没写的三个标签：`AUCTIONDB_REGION_SALE`、`AUCTIONDB_COMMODITY_DATA`、`AUCTIONDB_COMMODITY_SCAN_STAT`
——TSM 的白名单认识它们，但销售统计/商品市场在 Forever 没有数据来源（见踩坑 1 与第 4 节）。

> 行尾的 `--<标签,键,时间>` 是注释，Lua 直接忽略，只用于排查。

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

## 4. 实测验证：用 TSM 自己的代码跑一遍

`tools/appdata-verify/verify.js` 会从本仓库的 `addon/` 里**逐字抽取** TSM 的真实函数
（`TSM_APPHELPER_LOAD_DATA`、`IsCurrentRealm`、`LoadRegionRealmAppData`、`LoadAppData`、`UnpackData`、
`Table.Equal`、标签表、module-load 里的 region 推导），在 fengari（Lua 5.3）里配合 WoW 全局函数 shim 执行，
只把 `SessionInfo` / `LibTSMService` / `RealmInfo` 换成真实取值。

```bash
cd backend/tools/appdata-verify
npm install                     # 只依赖 fengari
node verify.js --appdata "D:\Games\World of Warcraft\_forever_\Interface\AddOns\TradeSkillMaster_AppHelper\AppData.lua"
# 其它角色：--realm "你的服务器" --faction Alliance --portal CN
```

对 2026-12-09 那份生产文件（296,536 字节，`/api/v1/appdata` 下载内容与游戏目录内文件
除 `APP_INFO` 末尾注释时间戳外逐字节相同）的实测结果：

| 验证项 | 结果 |
|---|---|
| `appDataRegion` 推导 | `Forever-CN` |
| `IsCurrentRealm("Roleplay PvP-Alliance")` | `true` |
| `IsCurrentRealm("PvP-Alliance")`（Forever 简写分支） | `true` |
| 文件编译 / 执行 | 成功，无报错，共 7 次 `LoadData` |
| 标签归类 | realm 3 个、region 2 个、commodity 1 个（空）、altRealm 无、被忽略 0 个 |
| 登录合并 `LoadRegionRealmAppData` | 无报错 |
| `realmData` 字段 | `historical, marketValue, marketValueRecent, minBuyout, numAuctions`，各 4543 条 |
| `regionData` 字段 | `regionHistorical, regionMarketValue`，各 4543 条 |
| 解码抽查 | `i:10003`：`3VO,4,460` → `{4088, 4, 4288}`（买断 40.88 金 / 4 个挂单 / 近期市场价 42.88 金）；`423` → `4163` |
| 反例：同一批物品再写进 commodity | 抛 `Duplicate data for item: i:10003`（证明坑 1 的机制） |

由此得到的两个补充结论（都是原文行为，不是推测）：

1. **同名字段 = 合并，不同名字段 = 各建一张表。** `LoadRegionRealmAppData`（161-187 行）用
   `tbl[next(loadedData.fieldLookup)]` 判断「这个标签的第一个字段在目标表里有没有表了」：
   - 没有 → 走 `assert(not tbl[field])` 分支，把该标签的每个字段都登记到同一张新表；
   - 有 → 走合并分支：先 `assert(Table.Equal(...))` 要求字段集**完全一致**，再逐物品合并，重复物品直接报错。

   realm 标签和 commodity 标签都写进同一个 `realmData`（`AuctionDB.lua:138` 与 `140`），所以官方样本里
   `COMMODITY_HISTORICAL` 的字段名故意与 `NON_COMMODITY_HISTORICAL` 相同（都是 `historical`，已在官方样本里确认），
   靠「物品互不重叠」共存 —— 这正是坑 1 的由来。
   我们写的三个 realm 标签字段集两两不同（`{historical}` / `{marketValue}` / `{minBuyout,numAuctions,marketValueRecent}`），
   所以各自独立成一列，互不影响。
2. **`APP_INFO.lastSync` 必须足够新。** `private.HandleLogin`（343-355 行）用
   `GetTime() - appInfo.lastSync <= 3600` 判断，超过 1 小时 TSM 会弹「TSM is missing important information
   from the TSM Desktop Application」，虽然价格仍会载入，但用户会以为数据没生效。
   服务端每次响应都用**当前时间**写 `lastSync`（`src/app.js:130`），所以 App 每次启动/每 5 分钟拉取都能刷新；
   若桌面端长期不运行，这个时间就会变旧。

## 5. 踩坑记录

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
- 即使物品不同，只要两边的**字段集不一致**（且第一个字段名相同、进入合并分支）→ `assert(Table.Equal(...))` 失败
- 字段在目标表里已存在 → `assert(not tbl[field])` 失败

**已实测**：把 `NON_COMMODITY_*` 的同一批数据再当作 commodity 投递，`LoadRegionRealmAppData` 立刻抛
`Duplicate data for item: i:10003`（复现命令见第 4 节）。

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

### ⚠️ 坑 8：复刻解析逻辑时，`strsplit` 是多返回值
`UnpackData`（`strsplit(",", data)` 配 `{}`）和 `IsCurrentRealm`（`{strsplit(" ", realmName)}`）都依赖
**WoW 的 `strsplit(分隔符, 字符串)` 返回多个值**。如果自己写模拟器把它实现成「返回一个 table」，
`{strsplit(...)}` 就变成「表里套表」，`#parts == 1`、`#tblData == 1`，
结果是简写服务器名匹配失效、解码时把 table 传给 `tonumber` 直接崩。
本仓库的 `tools/appdata-verify` 里 shim 用的是 `return table.unpack(out)`，请照抄。

### ⚠️ 坑 9：`lastSync` 超 1 小时会弹「TSM 缺少信息」
见第 4 节第 2 条。`message.id` 我们固定写 0（官方也常是 0），`news` 必须是数组。

## 6. 生成端自查清单

发布 `AppData.lua` 前建议跑一遍：

- [ ] 7 行、顺序与官方样本一致
- [ ] 每行 `fields[1] == "itemString"`，字段名与本文表格一致
- [ ] 物品键：纯数字裸写、其他加引号，且不含 `, " } ]`
- [ ] 数值全部经 `encodeValue`（32 进制 / 2^30 拆分）
- [ ] `APP_INFO` 含 `version/lastSync/message/news`
- [ ] realm 键 = `GetRealmName().."-"..阵营`，region 键 = `"Forever-"..Portal`
- [ ] 商品库与非商品库的物品**互不重叠**（目前商品库为空）
- [ ] `APP_INFO.lastSync` 是本次生成时间（服务端已保证）
- [ ] 跑一次 `node backend/tools/appdata-verify/verify.js --appdata ...`，全部 `[OK]`

## 7. 如何确认 TSM 真的读进去了

1. 数据文件写入：`<版本目录>\Interface\AddOns\TradeSkillMaster_AppHelper\AppData.lua`
2. 进游戏 `/reload` 或重登
3. 若读取成功，游戏会生成：
   `_forever_\WTF\Account\<账号>\SavedVariables\TradeSkillMaster_AppHelperDB.lua`
   —— 这个文件出现即代表 TSM 已消费数据（`AppHelper.private.SaveAppData` 写盘）
4. 失败排查：TSM 聊天框会打印 `Unknown AppHelper data` / `Duplicate data for item` 等错误；
   也可以用 `/tsm` 打开设置看 AppHelper 状态

## 8. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-09 | 初版；记录「商品/非商品不能重复写」踩坑（曾导致 TSM 会抛 Duplicate data，已回滚） |
| 2026-12-09 | 增加第 4 节：用 TSM 源码原文（fengari）实测验证，附可复现工具 `tools/appdata-verify`；补坑 8/9（strsplit 多返回值、lastSync 1 小时） |
| 2026-12-10 | 第 2 节拆为 2.1 全表 / **2.2 七行逐行作用**（对应价格源、工具提示行、为空的后果）；全链路见 [DATA_PIPELINE.md](DATA_PIPELINE.md) |