# TSM CN 服务端部署与测试完整指南

**目的**: 完整的后端服务部署、验证和测试流程  
**版本**: 1.0.0  
**环境**: Linux 服务器 / Windows WSL / 本地开发

---

> 相关文档：数据全流程（扫描 → 上传 → 聚合 → 下载 → TSM 读取）见 [DATA_PIPELINE.md](DATA_PIPELINE.md)；AppData 格式与踩坑见 [APPDATA_FORMAT.md](APPDATA_FORMAT.md)。

## 📋 目录

1. [本地开发](#本地开发)
2. [远程服务器部署](#远程服务器部署)
3. [VSCode SSH 部署](#vscode-ssh-部署)
4. [API 测试](#api-测试)
5. [游戏内集成测试](#游戏内集成测试)
6. [完整的端到端测试](#完整的端到端测试)
7. [监控和维护](#监控和维护)
8. [故障排查](#故障排查)

---

## 本地开发

### 环境要求

- Node.js 14+ (推荐 18 LTS)
- npm 6+
- Git (版本控制)

**检查版本:**

```bash
node --version    # v18.x.x
npm --version     # 9.x.x
git --version     # 2.x.x
```

### 本地快速启动

```bash
# 进入项目目录
cd I:\tsm-cn-server\backend

# 安装依赖
npm install

# 启动开发服务
npm run dev

# 应该看到:
# [INFO] 2026-12-08 HH:MM:SS - Server listening on localhost:3000
# [INFO] 2026-12-08 HH:MM:SS - API version: v1
```

### 本地测试

```bash
# 新开一个终端

# 健康检查
curl http://localhost:3000/health

# 获取状态
curl http://localhost:3000/api/v1/status

# 上传测试数据
curl -X POST http://localhost:3000/api/v1/auction-scan \
  -H "Content-Type: application/json" \
  -H "X-Player-ID: test_player" \
  -d '{
    "batch_id": "test001",
    "scans": [{
      "v": 1,
      "ts": 1702032000,
      "pid": "test_hash",
      "srv": {"n": "Roleplay PvP", "t": "PvP", "r": "CN", "f": "Alliance"},
      "items": [[2589, 1500, 1750, 45]]
    }]
  }'
```

---

## 远程服务器部署

### 服务器信息

```
地址: 43.165.167.132
用户: root
SSH 密钥: G:\Iedown\43.165.167.132_id_ed25519
部署位置: /www/wwwroot/tsm-cn/
端口: 3000
```

### 部署步骤

#### 步骤 1: SSH 连接到服务器

```bash
# Windows PowerShell
ssh -i G:\Iedown\43.165.167.132_id_ed25519 root@43.165.167.132

# 或 WSL/Linux
ssh -i /path/to/43.165.167.132_id_ed25519 root@43.165.167.132
```

#### 步骤 2: 创建部署目录

```bash
# 在服务器上执行
mkdir -p /www/wwwroot/tsm-cn
cd /www/wwwroot/tsm-cn
mkdir -p src data/raw_scans logs
```

#### 步骤 3: 上传项目文件

**方法 A: 使用 SCP 上传**

```bash
# 从本地上传整个项目
scp -i G:\Iedown\43.165.167.132_id_ed25519 -r I:\tsm-cn-server\backend\* \
  root@43.165.167.132:/www/wwwroot/tsm-cn/
```

**方法 B: 使用 Git Clone (如果有远程仓库)**

```bash
# 在服务器上
cd /www/wwwroot
git clone <repo-url> tsm-cn
cd tsm-cn
```

**方法 C: 手动创建文件 (已说明在下面)**

#### 步骤 4: 安装依赖

```bash
# 在服务器上
cd /www/wwwroot/tsm-cn
npm install
```

**如果安装失败:**

```bash
# 清除缓存后重试
npm cache clean --force
npm install

# 或指定国内镜像 (中国服务器)
npm config set registry https://registry.npmmirror.com
npm install
```

#### 步骤 5: 启动服务

```bash
# 前台运行 (调试)
node src/server.js

# 后台运行 (生产)
nohup node src/server.js > logs/out.log 2>&1 &

# 或使用 PM2 (推荐)
npm install -g pm2
pm2 start src/server.js --name "tsm-cn-server"
pm2 startup
pm2 save
```

---

## VSCode SSH 部署

### 前置条件

- VSCode 已安装
- 已安装 "Remote - SSH" 扩展
- SSH 密钥已配置

### 完整步骤

#### 步骤 1: 配置 SSH

**VSCode 中按 `Ctrl+Shift+P`，输入:**

```
Remote-SSH: Open Configuration File
```

**编辑配置文件，添加:**

```
Host tsm-cn-server
  HostName 43.165.167.132
  User root
  IdentityFile G:\Iedown\43.165.167.132_id_ed25519
  StrictHostKeyChecking no
```

**保存文件**

#### 步骤 2: 连接到服务器

**VSCode 左下角 → "Open Remote Window" → 选择 "tsm-cn-server"**

**等待 30 秒，VSCode 在服务器上安装远程服务**

✅ 看到左下角显示 `SSH: tsm-cn-server` 说明连接成功

#### 步骤 3: 打开远程文件夹

```
File → Open Folder → /www/wwwroot/tsm-cn
```

#### 步骤 4: 打开终端

```
Ctrl+` (反引号) 打开集成终端
或 Terminal → New Terminal
```

#### 步骤 5: 创建项目文件

**在 VSCode 中创建:**

```
1. 右键 → New File → package.json
2. 粘贴 package.json 内容
3. 右键 src 文件夹 → New File → server.js
4. 粘贴 server.js 内容
```

#### 步骤 6: 安装依赖

**在 VSCode 终端中:**

```bash
npm install
```

#### 步骤 7: 启动服务

```bash
node src/server.js

# 应该看到:
# [INFO] Server listening on localhost:3000
```

#### 步骤 8: 验证服务

**在新的 VSCode 终端中:**

```bash
curl http://localhost:3000/health

# 应该返回: {"status":"ok","timestamp":"..."}
```

#### 步骤 9: 实时查看日志

**在 VSCode 中查看 `logs/out.log` 文件**

**或在终端中:**

```bash
tail -f logs/out.log
```

---

## API 测试

### 测试 1: 健康检查

```bash
curl http://43.165.167.132:3000/health

# 预期响应:
# {"status":"ok","timestamp":"2026-12-08T..."}

# ✅ HTTP 200
```

### 测试 2: 服务器状态

```bash
curl http://43.165.167.132:3000/api/v1/status | jq .

# 预期响应包含:
# {
#   "status": "success",
#   "server": {"version": "1.0.0", "uptime": X, ...},
#   "stats": {"totalUploads": 0, ...}
# }

# ✅ HTTP 200
```

### 测试 3: 上传有效数据

```bash
curl -X POST http://43.165.167.132:3000/api/v1/auction-scan \
  -H "Content-Type: application/json" \
  -H "X-Player-ID: test_player" \
  -H "X-Client-Version: 1.0.0" \
  -d '{
    "batch_id": "test001",
    "scans": [{
      "v": 1,
      "ts": 1702032000,
      "pid": "player_hash",
      "srv": {"n": "Roleplay PvP", "t": "PvP", "r": "CN", "f": "Alliance"},
      "items": [[2589, 1500, 1750, 45], [2590, 2000, 2200, 50]]
    }]
  }'

# 预期响应:
# {
#   "status": "success",
#   "batch_id": "test001",
#   "records_accepted": 1,
#   "records_rejected": 0
# }

# ✅ HTTP 200
```

### 测试 4: 缺少必需参数

```bash
curl -X POST http://43.165.167.132:3000/api/v1/auction-scan \
  -H "Content-Type: application/json" \
  -d '{}'

# 预期响应:
# {
#   "status": "error",
#   "error_code": "MISSING_PLAYER_ID",
#   "message": "Missing X-Player-ID header"
# }

# ✅ HTTP 400
```

### 测试 5: 无效格式

```bash
curl -X POST http://43.165.167.132:3000/api/v1/auction-scan \
  -H "Content-Type: application/json" \
  -H "X-Player-ID: test" \
  -d '{"invalid": "data"}'

# 预期响应:
# {
#   "status": "error",
#   "error_code": "INVALID_FORMAT",
#   "message": "Invalid request format"
# }

# ✅ HTTP 400
```

### 测试 6: 获取数据

```bash
curl http://43.165.167.132:3000/api/v1/auction-data?server=PvP-Alliance&region=CN

# 预期响应:
# {
#   "status": "success",
#   "data": {
#     "server": "PvP-Alliance",
#     "region": "CN",
#     "items": {},
#     "stats": {...}
#   }
# }

# ✅ HTTP 200
```

---

## 游戏内集成测试

### 测试前准备

```
1. 确保客户端插件已安装
2. 确保后端服务正在运行
3. 确保客户端配置指向正确的服务器地址
```

### 测试步骤

#### 步骤 1: 验证插件加载

```
游戏中输入: /tsm_ah status

预期看到:
=== TSM Auction Helper Status ===
Version: 1.0.0
Enabled: Yes
Cached Scans: 0
Cache Size: 0 B
...
```

✅ 插件已加载

#### 步骤 2: 进行拍卖行扫描

```
1. 打开拍卖行窗口 (按 A)
2. 让 TSM 完成一次完整扫描 (~30-60 秒)
3. 等待扫描完成
4. 关闭拍卖行窗口
5. 等待 10 秒让插件处理
```

✅ 数据已采集

#### 步骤 3: 检查采集的数据

```
游戏中输入: /tsm_ah status

预期看到:
Cached Scans: 1          (之前是 0)
Cache Size: X KB         (非 0)
Last Upload: ...
```

✅ 数据已缓存

#### 步骤 4: 手动上传数据

```
游戏中输入: /tsm_ah upload

预期看到:
[TSM Auction Helper] Manual upload triggered

然后查看服务器日志:
[INFO] Received auction scan upload from ...
[INFO] Upload processed: 1 accepted, 0 rejected
```

✅ 数据已上传

#### 步骤 5: 验证服务器收到

```bash
# 在服务器上查看统计
curl http://43.165.167.132:3000/api/v1/status | jq '.stats'

# 应该看到:
# {
#   "totalUploads": 1,     (之前是 0)
#   "totalPlayers": 1,
#   "lastUploadTime": "...",
#   "status": "operational"
# }
```

✅ 数据已保存

#### 步骤 6: 检查保存的文件

```bash
# 在服务器上查看
ls -lh /www/wwwroot/tsm-cn/data/raw_scans/2026-12-08/

# 应该看到新创建的 JSON 文件
scan_1702032000000.json

# 查看文件内容
cat /www/wwwroot/tsm-cn/data/raw_scans/2026-12-08/scan_*.json | jq .
```

✅ 文件已保存

---

## 完整的端到端测试

### 测试场景: 5 次拍卖行扫描

```
总耗时: 10-15 分钟
目标: 验证系统的稳定性和完整性
```

### 执行步骤

#### Phase 1: 准备 (2 分钟)

```bash
# 1. 确认服务运行
curl http://43.165.167.132:3000/health

# 2. 记录初始状态
curl http://43.165.167.132:3000/api/v1/status | jq '.stats'
# 记录: totalUploads, totalPlayers
```

#### Phase 2: 第一次扫描 (3 分钟)

```
游戏内:
1. /tsm_ah status (记录初始状态)
2. 打开拍卖行，让 TSM 完成扫描
3. 关闭拍卖行
4. /tsm_ah status (验证数据采集)
5. /tsm_ah upload (手动上传)

服务器:
1. 查看日志确认接收
2. 检查文件保存
```

✅ 完成第 1 次

#### Phase 3: 重复扫描 (3+3+3 分钟)

```
重复 Phase 2，进行第 2、3、4、5 次扫描

每次都要:
- 完成拍卖行扫描
- 上传数据
- 验证服务器接收
```

#### Phase 4: 验证 (2 分钟)

```bash
# 最终统计
curl http://43.165.167.132:3000/api/v1/status | jq '.stats'

# 预期:
# {
#   "totalUploads": 5,     (5 次上传)
#   "totalPlayers": 1,     (同一个玩家)
#   "status": "operational"
# }

# 检查数据文件
ls -lh /www/wwwroot/tsm-cn/data/raw_scans/2026-12-08/
# 应该有 5 个 JSON 文件

# 计算总数据量
du -sh /www/wwwroot/tsm-cn/data/raw_scans/
```

✅ 完整的 5 次上传测试通过！

---

## 监控和维护

### 实时监控

```bash
# 查看实时日志
tail -f /www/wwwroot/tsm-cn/logs/out.log

# 监控进程
ps aux | grep "node src/server"

# 监控内存和 CPU
top -p $(pgrep -f "node src/server")

# 监控磁盘空间
df -h /www/wwwroot/tsm-cn/
du -sh /www/wwwroot/tsm-cn/data/
```

### 定期维护

```bash
# 每天: 检查磁盘空间
df -h

# 每周: 清理旧日志
find /www/wwwroot/tsm-cn/logs -mtime +7 -delete

# 每月: 备份数据
tar -czf /backup/tsm-cn-data-$(date +%Y%m%d).tar.gz \
  /www/wwwroot/tsm-cn/data/

# 每月: 更新依赖
cd /www/wwwroot/tsm-cn
npm update
npm audit fix
```

---

## 故障排查

### 问题 1: 服务无法启动

```bash
# 检查端口是否被占用
netstat -tlnp | grep 3000

# 查看 Node.js 进程
ps aux | grep node

# 检查日志
cat /www/wwwroot/tsm-cn/logs/out.log

# 尝试不同的端口
PORT=3001 node src/server.js
```

### 问题 2: npm install 失败

```bash
# 清除缓存
npm cache clean --force

# 使用国内镜像
npm config set registry https://registry.npmmirror.com

# 重新安装
npm install
```

### 问题 3: 数据无法上传

```bash
# 检查服务是否运行
curl http://localhost:3000/health

# 检查防火墙
ufw status
ufw allow 3000

# 检查数据目录权限
ls -la /www/wwwroot/tsm-cn/data/

# 修复权限
chmod -R 755 /www/wwwroot/tsm-cn/data/
```

### 问题 4: 内存占用过高

```bash
# 查看进程内存
ps aux | grep "node src/server"

# 重启服务
pm2 restart tsm-cn-server

# 或手动重启
pkill -f "node src/server"
node src/server.js &
```

---

## 🚀 完整的部署检查清单

### 本地开发

- [ ] Node.js 和 npm 已安装
- [ ] npm install 成功
- [ ] 本地服务启动成功
- [ ] 健康检查返回 200
- [ ] 本地 API 测试通过

### 远程服务器

- [ ] SSH 连接成功
- [ ] 目录已创建
- [ ] 文件已上传
- [ ] npm install 成功
- [ ] 服务已启动
- [ ] 外网可访问 (curl 成功)

### VSCode SSH

- [ ] Remote-SSH 扩展已安装
- [ ] SSH 配置正确
- [ ] 连接成功
- [ ] 文件可编辑
- [ ] 终端可执行命令

### API 测试

- [ ] 健康检查通过
- [ ] 状态查询通过
- [ ] 有效数据上传通过
- [ ] 无效数据拒绝正确
- [ ] 错误响应正确

### 游戏内测试

- [ ] 插件加载成功
- [ ] 拍卖行扫描正常
- [ ] 数据采集成功
- [ ] 手动上传成功
- [ ] 服务器接收数据
- [ ] 文件成功保存

### 完整端到端测试

- [ ] 5 次扫描完成
- [ ] 统计数据正确
- [ ] 文件数量正确
- [ ] 系统稳定运行
- [ ] 无错误日志

**全部通过 = ✅ 系统完全可用！**

---

## 📞 快速参考

| 任务 | 命令 |
|------|------|
| 本地启动 | `npm run dev` |
| 服务器部署 | `scp -r backend/* root@43.165.167.132:/www/wwwroot/tsm-cn/` |
| 安装依赖 | `npm install` |
| 启动服务 | `node src/server.js` 或 `pm2 start src/server.js` |
| 健康检查 | `curl http://localhost:3000/health` |
| 查看日志 | `tail -f logs/out.log` |
| 查看状态 | `curl http://localhost:3000/api/v1/status` |
| 重启服务 | `pm2 restart tsm-cn-server` |

---

## 📦 插件清单与下载（客户端"检测插件/是否需更新"用）

服务端提供两个**无需认证**的接口：

| 接口 | 说明 |
|------|------|
| `GET /api/v1/addons/manifest` | 插件清单（最新版本 + 下载地址 + sha256） |
| `GET /addons/<file>` | 下载清单里引用的压缩包 |

清单文件：`backend/data/addons.json`（改完下次请求即生效，**不用重启服务**），压缩包放在 `backend/data/addons/`。

```json
{
  "updatedAt": "2026-12-09T10:20:46Z",
  "addons": [
    {
      "id": "TSM_CNScan", "title": "TSM CN Scan", "required": true,
      "latest": "2.1.0", "minSupported": "2.0.0",
      "files": [{ "version": "2.1.0", "file": "TSM_CNScan-2.1.0.zip", "sha256": "…", "size": 4299 }]
    },
    { "id": "TradeSkillMaster", "title": "TradeSkillMaster", "required": true, "latest": "4.15.12", "files": [] }
  ]
}
```

- `files[].file` 只写文件名，服务端自动拼成 `https://api-tsmcn.nowhub.org/addons/<file>`；也可直接写完整 `url`
- `latest` 为 `null` 表示只检测是否安装、不比较版本（第三方插件不提供下载时用）
- 发布新版本流程：打包 `TSM_CNScan-<版本>.zip`（压缩包内顶层目录必须是 `TSM_CNScan/`）→ 上传到 `backend/data/addons/` → 改 `data/addons.json` 的 `latest` 与 `files`
- 客户端清单地址有三处兜底：`https://www1.nowhub.org/addons.json` → `https://wietrade.github.io/tsm-cn-addon/addons.json` → 本接口。**插件仓库已于 2026-12-10 转为 private，前两个 Pages 地址已 404，实际走本接口**；都取不到时用内置列表（只判断是否安装）

---

## 📄 AppData.lua 格式说明

生成的 `AppData.lua` 如何被 TSM 读取、字段含义、以及「商品/非商品不能重复写」等踩坑记录，
见 [APPDATA_FORMAT.md](APPDATA_FORMAT.md)（含 TSM 源码行号与自查清单）。

---
## 🔄 程序更新清单（客户端自动更新用）

| 接口 | 说明 |
|------|------|
| `GET /api/v1/app/update` | 程序更新清单（无需认证），内容与 GitHub Pages 的 `update.json` 同结构 |

- 文件：`backend/data/app-update.json`（改完下次请求即生效，无需重启）
- 客户端优先读 `https://www3.nowhub.org/update.json`，其次 github.io，最后才用本接口兜底
- 结构与字段说明见 `app/BUILD_GUIDE.md` 的「发布一个版本」

```bash
# 更新后同步到服务器
scp backend/data/app-update.json root@43.165.167.132:/www/wwwroot/tsm-cn-server/backend/data/
curl https://api-tsmcn.nowhub.org/api/v1/app/update
```

---

**TSM CN 服务端 - 完整的部署与测试指南** ✅

