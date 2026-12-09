# 官方 TSM 全量扫描 vs 我们旧版扫描记录：差异与改造总结

> 日期：2026-12-10 ｜ 环境：国服永续版（`WOW_PROJECT_CAMELOT` / Forever，区域键 `Forever-CN`，服务器 `Roleplay PvP-Alliance` 等）
>
> 一句话结论：**两边的价格数据本来就没有差别，差别只在「物品键的粒度」和「记录的包装方式」**。
> 按基础物品折叠后，官方与我们三次可配对的扫描**逐物品、逐价格档、逐数量 0 差异**。

---

## 1. 背景：为什么要先拿官方数据

TSM 官方插件本身没有「全量扫描」按钮，它的 `FullScan` 模块（把全量扫描结果上传给 TSM Desktop App）在版本判断里对 Retail / Forever 直接 `return`，所以永续版永远不会有官方全量扫描数据。

我们要做的自研链路是：`TSM_CNScan`（扫描）→ 桌面端（上传）→ 服务端（聚合）→ `AppData.lua`（给官方 TSM 读）。为了确认我们产出的数据「和官方一模一样」，先给官方 `FullScan.lua` 打了一个**临时实验补丁**（6 处，带 `[TSM-CN 实验]` 标记），让它在 Forever 上真的跑一次全量扫描并把结果落盘，拿到真实样本对照。补丁已于 2026-12-10 回退（`addon/patches/` 里留了三个版本的本地存档，不入库）。

---

## 2. 两边的数据长什么样

### 2.1 官方（补丁后落盘的 `TradeSkillMaster_AppHelperDB.fullScan`）

```lua
TradeSkillMaster_AppHelperDB.fullScan = {
  updateTime = 1796848988,
  data = { { scanTime = 1796848986, data = "<base64>" }, ... },
}
```

- 编码：`C_EncodingUtil.CompressString`（zlib）→ `EncodeBase64`；只保留最近 **12 小时**、物品数 **≤50 不写**、**只在 logout / `/reload` 时落盘**
- 明文结构：

```
1796846611,Forever,CN,Roleplay PvP,Alliance,小 杠炮        <- 首行 6 个字段
i:14484,246100x2                                          <- 每行一个物品：itemString,价格[x数量],...
i:7470::1:12720,15588
i:1990::1:12721,11000
```

### 2.2 我们旧版（`TSM_CNScan` 2.1.x，`FORMAT_VERSION = 1`）

```lua
TSM_CNScanDB.scans = {
  "1796846613#Roleplay PvP-Alliance#Forever-CN#i:14484=246100x2;i:7470=15588;i:1990=11000;...",
}
```

- 明文、每次扫描追加一条、只保留最近 30 条（`MAX_SCANS`）、`/reload` 或退出游戏时由游戏写盘
- 首段是 `时间#服务器键#区域键`，之后是 `物品键=价格[x数量],...`，物品之间用 `;` 分隔

---

## 3. 差异清单

| # | 差异 | 官方 | 我们旧版 | 影响 |
|---|---|---|---|---|
| 1 | **物品键粒度（核心）** | `itemString`，带 bonusId / 修饰：`i:7470::1:12720`、`i:1990::1:12721` | `i:<itemID>`：`i:7470`、`i:1990` | 同一个物品被官方拆成「基础键 + 若干变体键」，旧版只有基础键；价格本身相同，但**键对不上**，无法逐条比对 |
| 2 | 宠物键 | `p:<species>:<level>:<quality>`（如 `p:2118:25:3`） | `p:<species>`（如 `p:2118`） | 同种宠物不同等级/品质在旧版被合并 |
| 3 | 头部字段 | `startTime,gameVersion,region,realm,faction,character` | `时间#服务器键#区域键` | 官方多了 gameVersion / faction / 角色名；我们多了「服务器键=realm-faction」的拼法 |
| 4 | 行内分隔符 | 行 = `,` 分隔；物品之间换行 | `#` 分段、`=` 连接、`;` 分物品 | 只是语法差异，语义一致 |
| 5 | 落盘策略 | zlib+Base64、只留 12h、<50 不写、只在 logout/reload 写 | 明文、留 30 次、同上时机写 | 存储成本与可回溯窗口不同 |
| 6 | 触发方式 | Forever 版本被 `return` 跳过，必须打补丁才有数据 | 我们自己调 `C_AuctionHouse.ReplicateItems()` | 决定「谁来发起扫描」 |
| 7 | 价格口径（**确认一致**） | 只记一口价；`buyout = floor(整堆总价 / 数量)` 折算单价；同价合并数量、按价格升序 | 同上（`math.floor(buyout / count)`） | **无差异** |

### 差异 1 的实际规模（同一次拍卖快照）

| 官方扫描时间 | 官方行数（变体键） | 折叠后基础键 | 其中变体键 | 我们同一次记录 |
|---|---|---|---|---|
| 1796844696 | 5,010 | **3,654** | 2,186（43.6%） | 未采集 |
| 1796845667 | 4,959 | 3,634 | 2,160 | 未采集 |
| 1796846611 | 4,877 | **3,589** | 2,110 | 4,877 ✅ |
| 1796848148 | 4,763 | **3,550** | 2,015 | 4,763 ✅ |
| 1796848986 | 4,704 | **3,530** | 1,971 | 4,704 ✅ |

关键旁证：我们旧版 legacy 键那几次扫描的记录条数分别是 **3,654 / 3,589 / 3,550**，与官方折叠后的基础键数量**完全相等** —— 说明旧版并没有漏数据，只是粒度更粗。

### 确认「没有差异」的部分

| 口径 | 官方（`FullScan.lua`） | 我们 |
|---|---|---|
| 价格单位 | 单价 = `floor(整堆一口价 / 堆叠数量)` | `math.floor(buyout / count)`，同 |
| 无一口价 | 跳过（`buyout == 0`） | 跳过 |
| 同价合并 | 同价的数量相加，输出 `价格x数量`，数量为 1 时只写价格 | 同 |
| 排序 | 按价格升序 | 同 |
| 采集范围 | `C_AuctionHouse` 全量副本（`ReplicateItems`），只有一口价的商品 | 同 |

---

## 4. 官方 itemString 的生成规则（逆推 + 实测验证）

来源：`LibTSMTypes/Source/Item/ItemString.lua` 的 `ToItemString → FixItemString → FilterBonusIdsAndModifiers`。我们拿 15 条真实 link 逐条验证后本地复刻：

1. 从 link 取 id、第 8 字段 `rand`、第 14 字段起的 `tail`：
   `cnIQ3:|Hitem:264051::::::::40:1482:::::::::|h[工匠文书：凤凰短裤]|h|r`
2. 拼 `i:<id>:<rand>:<tail>`，把 `:0:` 压成 `::`，去掉尾部 `:0`/空段
3. `tail` 结构是 `numBonusIds:bonusIds...:numModifiers:type:value...`
4. **bonusId 过滤后必须保留计数前缀**：`Filter` 返回 `#list .. ":" .. ids`，所以结果是 `::1:12720` 而不是 `::12720` —— 少写这个 `1:` 会全表对不上
5. 修饰（modifiers）只保留 `type = 9`（IMPORTANT）与额外属性 `29 / 30`；永续版常见随机词缀 `type = 28` 被丢弃
6. 宠物：`battlepet:<species>:<level>:<quality>` → `p:<species>:<level>:<quality>`
7. 等级键 `i:123::i456`（`::i<等级>`）是合法形态，**不能折叠**成 `i:123`

三个踩过的坑：

- `_G.TradeSkillMaster` **不存在**（TSM 内部表不会挂全局），所以不能直接调 TSM 的 `ItemString.Get`；但 `LibStub("LibBonusId")` 可用
- `GetReplicateItemLink` 在物品信息没缓存时返回 `nil`，必须分轮重试（实测缺 link 4,106 → 2,963 → 2,322 → 500 → 0）
- `hooksecurefunc` 在原函数**之后**执行，`REPLICATE_ITEM_LIST_UPDATE` 可能早于它；且 `GetNumReplicateItems()` 会随数据分批到达而增长，必须轮询 + 增量处理

---

## 5. 我们做了哪些修改

### 5.1 插件 `addon/TSM_CNScan`（2.2.x）

- **本地实现完整归一化**（不依赖 TSM 内部库）：`SplitFields` / `StripTrailingColons` / `FilterBonusAndModifiers` / `NormalizeLink`，规则即第 4 节；`GetItemKey()` 优先用归一化键，失败才退回 `i:<itemID>` / `p:<species>` 并统计兜底条数。`LibBonusId` 通过 `pcall(LibStub, "LibBonusId", true)` 取用。
- **扫描引擎修复**（为了真的拿到 `itemString` 必须解决）：轮询 `GetNumReplicateItems` 代替事件、增量处理分批到达的数据、缺 link 分帧多轮重试（上限 6 轮、无进展即停）、扫描 token 覆盖 + 看门狗、`/cnscan reset`。
- **手动入口**：拍卖行标签栏里的「CN 扫描」标签（TSM 内置 `LibAHTab-1-0`），标签页内有「开始全量扫描 / 强制扫描（跳过冷却）」按钮和实时状态；`LibAHTab` 不可用时退回拍卖行右上角按钮。打开拍卖行**不再自动扫描**。
- **调试/校验命令**：`/cnscan status|scan|scan force|auto on/off|autoimport on/off|tab|clear|verify|tsm|dump|import|reset`。`/cnscan dump` 导 15 条真实 link 样例，`/cnscan verify` 与官方落盘数据逐键逐价比对。

### 5.2 服务端 `backend`

- `src/db.js`：新增 `baseItemString()`，入库前把变体键折叠到基础键（`i:123::1:12720 → i:123`、`p:2118:25:3 → p:2118`、等级键 `i:123::i456` 保持），同一物品的多行先合并价格点再 `summarize()`。这样 AppData 里只有基础键，TSM 查询时的回退链（`ToLevel` → `GetBaseFast`，见 `AuctionDB.lua:207`）能保证变体物品照样查到价，且基础键统计到该物品**全部**拍卖。
- 新增 `tools/fold-variant-keys.js`：历史数据一次性迁移（`--db <path>` dry-run，`--apply` 自动备份后写库），并同步修正 `scans.item_count`；配套 `test/fold-keys.test.js`。
- 判重加强：除 `UNIQUE(realm_key, scanned_at, uploader)` 外，新增「同一上传者 + 同服同区 + 逐行内容完全一致 + 时间差 ≤300 秒」的同快照判重（插件自己扫一遍、又把官方 fullScan 导入上传时会产生两条）。
- 线上执行结果：**折叠** 15 次扫描 57,249 行 → 删 8,067 行变体行、合并 3,218 组 → 52,400 行；**再去重** 删掉一条内容完全重复的扫描（3,530 行）→ 14 次扫描 48,870 行；AppData 583,174 → 305,815 字节，变体键 0。

### 5.3 官方 TSM（实验补丁，已回退）

- 6 处改动让 `FullScan` 在 Forever 上可用：版本判断加 `IsForever` 分支、`Enable` 记录状态、`StartScan` 允许 `INTERRUPTED` 重来、完成提示、`EncodeScanData` 缓存 + `/tsmfullscan`、`HandleAuctionHouseShow` 恢复为只有 Mists 弹窗。
- 目的达成后已恢复原版（7,032 字节、0 处标记），三个版本只在本地 `addon/patches/` 存档（不入库）；重做方法见 [PLUGIN_MODIFICATION_GUIDE.md](https://github.com/wietrade/tsm-cn-addon/blob/main/PLUGIN_MODIFICATION_GUIDE.md)。
- 回退后的影响：`/cnscan verify`、`/cnscan import` 只能读到补丁期最后落盘的历史数据（已有提示文案）；**产品链路不依赖该补丁**。

---

## 6. 验证结果

### 6.1 逐键逐价比对（离线复现 `/cnscan verify`）

| 扫描时间 | 变体键（插件原样） | 折叠到基础键（入库后） |
|---|---|---|
| 1796846611 | 官方 4,877 / 我们 4,877，仅官方 0、仅我们 0、价量不一致 **0** | 3,589 / 3,589，**0** |
| 1796848148 | 4,763 / 4,763，**0** | 3,550 / 3,550，**0** |
| 1796848986 | 4,704 / 4,704，**0** | 3,530 / 3,530，**0** |

游戏中 `/cnscan verify` 同样输出：`条目数: 我们 4704 / 官方 4704；仅我们 0，仅官方 0，价格数量不一致 0` → `结果: 完全一致`。

### 6.2 AppData 可用性

- `backend/tools/appdata-verify/verify.js`（直接跑 TSM 的 `AppData.lua` / `AppHelper` / `AuctionDB` 原文）：载入、合并、解码全部通过，`realmData` 每个字段 4,682 个物品，无「Duplicate data for item」。
- 迁移后逐物品比对：4,432 个物品数值**完全不变**，249 个因「把变体拍卖并回基础键」而更新（更准），0 个丢失。
- `npm test`：`appdata / market / db / aggregate / addons / app / fold-keys` 七个套件全过。

---

## 7. 已知限制 / 还能改进

1. 客户端全量扫描有**约 15 分钟节流**，重复触发会重置冷却，连续触发只会拿到 `GetNumReplicateItems() == 0`（TSM 自己也会卡在 `Started full scan.`）。所以「强制扫描」要慎用。
2. AppData 目前只保留基础键；如果以后发现某些物品 TSM 只按变体键查询（不回退），可以考虑同时输出变体行。
3. 区域/服务器聚合口径（`minBuyout` 取 48h 最近一次、`marketValue` 取最便宜 15% 数量的加权均价、中位数窗口 3/14/60 天）是我们自己的实现，**不追求与官方 TSM Desktop App 的算法一致**——只保证输入数据一致。
4. `TradeSkillMaster_AppHelperDB.fullScan` 现在会冻结在补丁期最后一次扫描；`/cnscan status`、`/cnscan verify` 的提示已说明这一点，长期可以删掉这份历史数据。
