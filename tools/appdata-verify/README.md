# appdata-verify

用 **TSM 自己的 Lua 代码**验证一份 `AppData.lua` 能不能被正确读取。

不是重新实现一遍解析逻辑，而是从 `../../../addon/` 里逐字抽取 TSM 的真实函数
（`TSM_APPHELPER_LOAD_DATA`、`IsCurrentRealm`、`LoadRegionRealmAppData`、`LoadAppData`、`UnpackData`、
`Table.Equal`、标签表、module-load 里的 region 推导），在 [fengari](https://github.com/fengari-lua/fengari)
（Lua 5.3）里执行。只有 WoW 的全局函数（`strfind`/`gmatch`/`strsplit`…）用 shim，
`SessionInfo` / `LibTSMService` / `RealmInfo` 用真实取值替代。

## 用法

```bash
npm install
node verify.js --appdata "D:\Games\World of Warcraft\_forever_\Interface\AddOns\TradeSkillMaster_AppHelper\AppData.lua"
```

| 参数 | 说明 | 默认 |
|---|---|---|
| `--appdata` | 要验证的 `AppData.lua`（必填） | — |
| `--addon` | TSM 插件目录 | 仓库里的 `addon/` |
| `--realm` | 角色所在服务器名（`GetRealmName()`） | `Roleplay PvP` |
| `--faction` | 阵营 | `Alliance` |
| `--portal` | `GetCVar("Portal")`，国服 Forever 为 `CN` | `CN` |

其它区服例如：

```bash
node verify.js --appdata "..." --realm "YourRealm" --faction Horde --portal TW
```

## 输出

依次检查：键值推导 → 文件加载 → 标签归类 → 登录合并 → 解码抽查 → 反例（重复投递给 commodity 必须报错）。
每项打印 `[OK]` / `[FAIL]`，最后给出结论；**有失败时退出码为 1**，方便接进 CI。

```
== 4. 登录合并 + 解码（AuctionDB.lua 原文执行）==
  [OK]   合并无报错
  realmData 字段 : historical, marketValue, marketValueRecent, minBuyout, numAuctions
    realm.minBuyout          items=4543   fieldIndex=1
...
```

## 注意

- shim 里的 `strsplit` 必须返回**多个值**（WoW 行为），不能返回 table，否则 `{strsplit(...)}` 会变成表里套表。
- Lua 5.3 与 WoW 的 5.1 差异（`loadstring`、`unpack`、`math.pow`）在脚本开头已兼容。
- `itemLookup` 的值在 `UnpackData` 调用后会被就地替换成数组，这是 TSM 的缓存行为，输出里 `<已解码>` 属于正常现象。
- 相关文档：[../../APPDATA_FORMAT.md](../../APPDATA_FORMAT.md)
