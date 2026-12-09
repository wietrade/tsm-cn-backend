# 数据全流程：从拍卖行扫描到 TSM 显示价格

本文是**端到端的数据流总览**：一次扫描的数据从哪里产生、经过哪些文件、每一步由谁做、失败时怎么查。
格式与 TSM 读取细节见 [APPDATA_FORMAT.md](APPDATA_FORMAT.md)（那份是“下游契约”，本文是“全链路”）。

涉及三个仓库：`addon/`（游戏内插件）、`app/`（Tauri 桌面端）、`backend/`（Node.js 服务端）。

---

## 0. 一句话版本

```
游戏内扫拍卖行 → TSM_CNScanDB（内存）→ reload 时客户端写 SavedVariables
   → 桌面端读该文件并 POST /api/v1/auction-scan
   → 服务端单次聚合入库 → 跨扫描/跨服聚合 → 生成 AppData.lua
   → 桌面端下载并覆盖 TradeSkillMaster_AppHelper\AppData.lua
   → 下次登录/reload 时 TSM 读取 → 工具提示显示价格
```

```
  游戏内（玩家电脑）                                          服务器 43.165.167.132
  ─────────────────────                                      ────────────────────────────
  插件 TSM_CNScan
    hook C_AuctionHouse.ReplicateItems
    → TSM_CNScanDB.scans[]（内存，最多 30 条）
        │  /reload 或退出游戏（客户端写盘）
        ▼
  WTF\Account\<账号>\SavedVariables\TSM_CNScan.lua
        │ ① 桌面端读取并解析
        ▼
  桌面端 tsm-cn-app（Rust）
        │ ② POST /api/v1/auction-scan ──────────────────────►   app.js  → db.insertScan
        │                                                       market.summarize()  单次聚合
        │ ③ GET /api/v1/appdata ─────────────────────────────►   aggregate.buildSets() 跨扫描
        │                                                        builder + encoder 生成 Lua
        ▼
  Interface\AddOns\TradeSkillMaster_AppHelper\AppData.lua
        │ ④ 覆盖写入（旧文件备份为 .lua.bak）
        │ ⑤ 下次登录 / reload 时 TSM 读取
        ▼
  TSM AuctionDB → 工具提示 / 制作成本 / 购物
```

---

## 1. 角色与文件对照表

| 文件 | 谁写 | 谁读 | 内容 |
|---|---|---|---|
| `Interface\AddOns\TSM_CNScan\TSM_CNScan.lua` | 我们（插件源码） | 游戏客户端 | 挂钩全量扫描、组装数据 |
| `WTF\Account\<账号>\SavedVariables\TSM_CNScan.lua` | **游戏客户端**（序列化） | 桌面端 | `TSM_CNScanDB`：扫描字符串、lastInfo |
| `WTF\Account\<账号>\SavedVariables\TradeSkillMaster*.lua` | 游戏客户端 | （我们**不读**） | TSM 自己的设置/统计，**不含价格** |
| `~/.tsm_cn_app_uploaded.json` | 桌面端 | 桌面端 | 已上传签名 `最新扫描时间#条数` |
| `backend\data\tsm-cn.db` | 服务端 | 服务端 | `scans` / `scan_items` 两张表 |
| `Interface\AddOns\TradeSkillMaster_AppHelper\AppData.lua` | **服务端生成 → 桌面端写入** | TSM | 价格数据（唯一“输入”文件） |

方向记法：`AppData.lua` 是**数据进游戏**，`SavedVariables\TSM_CNScan.lua` 是**数据出游戏**。

---

## 2. 阶段 1：游戏内扫描（addon）

源码 [TSM_CNScan.lua](https://github.com/wietrade/tsm-cn-addon/blob/main/TSM_CNScan/TSM_CNScan.lua)。

| 项 | 值 |
|---|---|
| 触发 | `hooksecurefunc(C_AuctionHouse, 'ReplicateItems')` + 事件 `REPLICATE_ITEM_LIST_UPDATE`，或 `/cnscan scan` |
| 读取 | `C_AuctionHouse.GetReplicateItemInfo(i)` → 数量(3)、一口价(10，整堆总价)、物品 ID(17)；再用 `GetReplicateItemLink(i)` 生成物品键 |
| 物品键 | **与官方 TSM 全量扫描完全一致**：本地实现 TSM 的 `ToItemString → FixItemString → FilterBonusIdsAndModifiers`（含 bonusId 过滤，过滤时调用 LibStub("LibBonusId")）；例如 `i:7470::1:12720`，宠物为 `p:<species>:<level>:<quality>`。link 解析失败时才退回 `i:<itemID>` |
| 单价 | `math.floor(一口价 / 数量)` |
| 归并 | 同物品键同单价累加数量（`AddAuction`） |
| 批量 | 每帧 250 条，避免卡；拍卖行关闭则本次作废 |
| 冷却 | 官方全量扫描 15 分钟一次（用 `lastReplicate` 判断） |
| 命令 | `/cnscan scan` / `status` / `clear` / **`verify`**（与官方落盘的 fullScan 逐项比对） |
| 留存量 | 最多 30 条扫描（`MAX_SCANS`） |
| 服务器键 | `GetRealmLabel().."-"..UnitFactionGroup('player')`，如 `Roleplay PvP-Alliance` |
| 区域键 | `'Forever-'..GetCVar('Portal')`，如 `Forever-CN` |

一条扫描记录最终是一行字符串（字段用 `#` 分隔，物品之间用 `;`）：

```
1796837326#Roleplay PvP-Alliance#Forever-CN#i:2770=299x12,300x57,305x3;i:14484=246100x2;i:7470::1:12720=15588
```

| 段 | 含义 |
|---|---|
| `1796837326` | 扫描时间（unix 秒） |
| `Roleplay PvP-Alliance` | 服务器键（`GetRealmLabel()` + 阵营） |
| `Forever-CN` | 区域键（`'Forever-'` + `Portal`） |
| 其余 | `物品=单价[x数量],单价…;物品=…`，单价单位是铜币 |

> 用 `#` / `;` 分隔是因为游戏写存档会把 `|` 转义成 `||`。
> 物品键里可能带 `:`（`i:7470::1:12720`），但不会出现 `# ; , =`，所以不影响分隔。

## 3. 阶段 2：写存档（游戏客户端）

- 插件**无法直接写文件**（WoW 的 Lua 没有 `io`），它只维护全局变量 `TSM_CNScanDB`；
- [TSM_CNScan.toc](https://github.com/wietrade/tsm-cn-addon/blob/main/TSM_CNScan/TSM_CNScan.toc) 里 `## SavedVariables: TSM_CNScanDB` 声明要存；
- 客户端在 **`/reload` 或退出游戏** 时把该表序列化成 `WTF\Account\<账号>\SavedVariables\TSM_CNScan.lua`。

**这是最容易踩的时序坑**：扫描完不 reload，文件不更新，桌面端读到的还是旧数据。

## 4. 阶段 3：桌面端采集与“有没有新数据”（app）

相关文件 [sync.rs](https://github.com/wietrade/tsm-cn-app/blob/main/src-tauri/src/sync.rs)、[scheduler.rs](https://github.com/wietrade/tsm-cn-app/blob/main/src-tauri/src/scheduler.rs)。

1. `collect_scans()`：扫描 `WTF\Account\*\SavedVariables\TSM_CNScan.lua`（**所有账号**），正则取出所有扫描行；
2. `parse_scan_line()`：拆成 `{scanned_at, realm_key, region_key, items: [(itemString, [(单价,数量),…])]}`；
3. `scan_signature()`：签名 = `最新扫描时间#扫描条数`，与 `~/.tsm_cn_app_uploaded.json` 比较：
   - 有变化 → 全量同步（上传 + 下载）
   - 没变化 → 只做 pull（下载最新 AppData）
4. 定时：`GAME_POLL_SECS = 5`（进程轮询）、默认每 `interval` 分钟（默认 5）巡检一次；**检测到游戏进程退出后立即同步一次**。

能识别 `Wow.exe / WowClassic.exe / Wow-64 / WowT`。

## 5. 阶段 4：上传与入库（HTTP + 单次聚合）

`POST /api/v1/auction-scan`（需 `X-API-Key` 或 `Authorization: Bearer`），请求体：

```json
{
  "realmKey": "Roleplay PvP-Alliance",
  "regionKey": "Forever-CN",
  "scannedAt": 1796837326,
  "items": [
    ["i:2770", [[299, 12], [300, 57], [305, 3]]],
    ["i:14484", [[246100, 2]]]
  ]
}
```

服务端（[app.js:94-118](src/app.js)）：

| 步骤 | 规则 |
|---|---|
| 鉴权 | Key 无效 → 403；未配置 Key → 503；`uploader` 记录 **Key 的 sha256 前 16 位**，不存原文 |
| 校验 | `realmKey/regionKey` 匹配 `^[\p{L}\p{N} _.\-]{1,64}$`；`scannedAt` 不得早于 90 天前、不得比服务器时间晚 1 小时以上 |
| 去重 | 唯一键 `(realm_key, scanned_at, uploader)` → 重复返回 `duplicate`；另外**同一次快照**也判重：同一上传者 + 同服同区 + 内容逐行完全一致 + 时间相差 ≤300 秒（插件自己扫一遍、又把官方 fullScan 导入上传时会出现两条） |
| 单次聚合 | 先按**基础物品折叠**（`i:123::1:12720` → `i:123`，`p:2118:25:3` → `p:2118`，等级键 `i:123::i456` 保持），再 [market.js:summarize()](src/aggregate/market.js)：`minBuyout` = 最便宜档；`numAuctions` = 总数；`marketValue` = 最便宜 15% 数量的**加权均价**，剔除超均值 1.5σ 的离群价 |
| 入库 | `scan_items(scan_id, item_string, min_buyout, num_auctions, market_value)`；保留 90 天，每小时清理一次 |

> 单次聚合发生在**入库时**，所以修改 `market.js` 的算法只影响之后新入库的扫描。

### 历史数据：把变体键折叠到基础键

折叠逻辑只对新上传的扫描生效。库里已有的变体行（例如折叠补丁上线前上传的官方 fullScan）用 [tools/fold-variant-keys.js](tools/fold-variant-keys.js) 一次性处理：

```bash
node tools/fold-variant-keys.js --db data/tsm-cn.db            # dry-run，只打印每个扫描会合并/删除多少行
node tools/fold-variant-keys.js --db data/tsm-cn.db --apply    # 先自动备份 <db>.bak-<时间戳>，再写库
```

合并规则：同一扫描里同基础键的多行 → `minBuyout` 取最小、`numAuctions` 求和、`marketValue` 按 `numAuctions` 加权平均（原始价格点已在上传时汇总，这是等价近似），并同步修正 `scans.item_count`。

TSM 侧查价是「先 `itemString`（等级键），再回退 `baseItemString`」（[AuctionDB.lua:207-227](../addon/TradeSkillMaster/LibTSMService/Source/AuctionDB/AuctionDB.lua:207)），所以只保留基础键不会导致变体物品查不到价，反而让基础键统计到该物品**全部**拍卖。

官方 fullScan 与我们旧版记录的完整差异对照、以及改造清单：[OFFICIAL_FULLSCAN_VS_OURS.md](OFFICIAL_FULLSCAN_VS_OURS.md)。

## 6. 阶段 5：跨扫描 / 跨服聚合（aggregate.js）

[aggregate.js](src/aggregate/aggregate.js) 把“一次扫描的一行”变成“多个历史窗口的一个值”：

| 输出字段 | 口径 |
|---|---|
| `minBuyout` / `numAuctions` | **48 小时内最近一次**扫描的值 |
| `marketValueRecent` | 近 **3 天**各次扫描 `marketValue` 的**中位数** |
| `marketValue` | 近 **14 天**「每日均值」的中位数 |
| `historical` | 近 **60 天**「每日均值」的中位数 |
| `regionMarketValue` / `regionHistorical` | 区域（`Forever-CN`）内**各服**对应值的中位数 |

窗口可用参数覆盖（`DEFAULTS`）。数据攒不够时窗口会重合，例如只有 1 天数据 → `marketValue == historical`（TSM 趋势箭头显示 `▲0%`）。

`buildSets()` 再把结果摊成 6 个数据标签的行（`COMMODITY_HISTORICAL` 固定空行），加上 `APP_INFO` 共 7 行。

## 7. 阶段 6：生成 AppData.lua

| 层 | 位置 | 职责 |
|---|---|---|
| 格式 | [builder.js](src/appdata/builder.js) | 7 个标签的顺序与字段名、`downloadTime`、`APP_INFO`、行尾注释 |
| 编码 | [encoder.js](src/appdata/encoder.js) | 数值转 32 进制，>6 字符按 `低 6 位 + 高位 × 2^30` 拆分 |
| 路由 | [app.js:123-132](src/app.js) | `lastSync = now()`（每次请求都是新时间），拼好后直接返回文本，不落盘、不缓存 |

**每行在 TSM 里到底起什么作用**（对应哪个价格源、工具提示哪一行、为空的后果）见
[APPDATA_FORMAT.md 2.2 节](APPDATA_FORMAT.md#22-我们文件里这-7-行各自的作用)。

realm 键 = 请求参数 `realm`，region 键 = 请求参数 `region`，两者由桌面端从扫描记录里带过来。

## 8. 阶段 7：下载、覆盖与 TSM 读取

1. 桌面端 `GET /api/v1/appdata?realm=…&region=…` → 写入
   `Interface\AddOns\TradeSkillMaster_AppHelper\AppData.lua`（备份为 `.lua.bak`）；
2. TSM 在**登录（含 `/reload`）** 时按 [APPDATA_FORMAT.md](APPDATA_FORMAT.md) 的链路读取：
   `TSM.LoadData` → `TSM_APPHELPER_LOAD_DATA`（按标签归类）→ `AuctionDB.HandleLogin`
   → `LoadRegionRealmAppData`（合并）→ `LoadAppData` / `UnpackData`（解码）；
3. 之后价格来源直接读这些字段：`DBMarket` ← `realmData.marketValue`、
   `DBMinBuyout` ← `minBuyout`、`DBHistorical` ← `historical`、`DBRegionMarketAvg` ← `regionData.regionMarketValue`。

> 登录后再改 `AppData.lua` 不会即时生效，需要再一次 `/reload`。

---

## 9. 一次完整循环（真实时间线示例）

| 时间 | 事件 | 结果 |
|---|---|---|
| 01:28:46 | 游戏内全量扫描 | `TSM_CNScanDB.scans` 新增一行（3761 种物品） |
| 01:29:26 | `/reload` | 客户端写出 `SavedVariables\TSM_CNScan.lua` |
| 01:30:15 | 桌面端上传 + 下载 | 服务端 `scans: 7`；`AppData.lua` 302,221 字节 |
| 01:36:40 | 再次 `/reload` | TSM 读取新文件，`TradeSkillMaster*.lua` 存档刷新 |
| 之后 | 工具提示 | 铜矿石：2689 个拍卖 / 最低 2银99铜 / 市场 2银52铜 |

## 10. 排障速查

| 现象 | 先看什么 | 判断依据 |
|---|---|---|
| 游戏里没有价格 | `AddOns\TradeSkillMaster_AppHelper\AppData.lua` 的修改时间 | 文件没更新 → 桌面端没同步；文件是新的 → 需要 `/reload` |
| 桌面端提示“没有找到扫描记录” | `SavedVariables\TSM_CNScan.lua` | 文件不存在/没有 `scans` → 没扫描或扫描后没 reload |
| 上传 0、重复 N | `~/.tsm_cn_app_uploaded.json` | 签名已是最新，属正常 |
| 上传失败 404/401 | 程序日志 + 服务端 `journalctl -u tsm-cn-server` | 端点/Key 不对（Key 是编译期注入，缺失即 401） |
| 价格明显不对 | `scan_items` 的 `min_buyout` | 单价是否 `天价/数量` 正确；`market.js` 算法是否被改 |
| TSM 报 `Duplicate data for item` | AppData 内容 | 同一物品被写进两个字段名相同的标签（见 APPDATA_FORMAT 坑 1） |
| TSM 弹“缺少桌面程序信息” | `APP_INFO.lastSync` | 与当前时间差 > 1 小时 → 桌面端长时间没跑 |

数据库速查（服务器上）：

```bash
sqlite3 /www/wwwroot/tsm-cn-server/backend/data/tsm-cn.db \
  "select count(*), max(scanned_at) from scans;"
sqlite3 ... "select item_string, min_buyout, num_auctions, market_value
             from scan_items where scan_id = (select max(id) from scans) limit 5;"
```

## 11. 验证手段

- 生成端：`cd backend && npm test`（6 个套件）
- **格式端**：`cd backend/tools/appdata-verify && npm install && node verify.js --appdata "<游戏目录>\...\AppData.lua"`
  —— 用 TSM 源码原文（fengari）跑一遍加载/归类/合并/解码，`[FAIL]` 时退出码 1。
  `--addon` 可指向**游戏内实际安装**的 TSM，而不是仓库副本。
- 线上：`curl -H "X-API-Key: …" https://api-tsmcn.nowhub.org/api/v1/status`

## 12. 想改什么，改哪里

| 需求 | 改这里 |
|---|---|
| 扫描更细/更多物品、改扫描记录格式 | `addon/TSM_CNScan/TSM_CNScan.lua`（注意同步改 `sync.rs` 的解析） |
| 单价/离群值算法、`LOW_FRACTION`、`SIGMA` | `backend/src/aggregate/market.js` |
| 历史窗口、区域汇总方式 | `backend/src/aggregate/aggregate.js` |
| 标签、字段名、`APP_INFO` | `backend/src/appdata/builder.js` |
| 32 进制编码 | `backend/src/appdata/encoder.js` |
| 上传/下载频率、签名判断、游戏退出即同步 | `app/src-tauri/src/{scheduler,sync}.rs` |
| 接口路径、鉴权、去重 | `backend/src/app.js`、`backend/src/db.js` |

## 13. 相关文档

| 文档 | 说明 |
|---|---|
| [APPDATA_FORMAT.md](APPDATA_FORMAT.md) | AppData.lua 格式、TSM 读取链路、7 个踩坑、实测验证 |
| [SERVER_DEPLOYMENT_TESTING.md](SERVER_DEPLOYMENT_TESTING.md) | 服务端部署、接口测试、运维 |
| [tools/appdata-verify](tools/appdata-verify/README.md) | 用 TSM 源码校验 AppData 的工具 |
| [app/DEVELOPMENT.md](https://github.com/wietrade/tsm-cn-app/blob/main/DEVELOPMENT.md) | 桌面端开发说明 |
| [addon/README.md](https://github.com/wietrade/tsm-cn-addon/blob/main/README.md) | 插件安装与命令 |
