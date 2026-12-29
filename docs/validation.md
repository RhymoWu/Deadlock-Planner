# 2.0-alpha.0 交付验证

本次将原计划中的评测、手动出装、MCP 复盘、桌面试用和回退功能合并交付。1.x 目录、原启动入口、数据和发行包独立保留。核验使用 Windows x64、Node.js 24.9.0 和 Electron 45.8.2。

## 已验证

| 范围 | 实际结果 |
|---|---|
| 自动化回归 | 2.0 目录下 `npm test` 通过 196 项，无跳过。包含自动图本地提交、技能收益、检索压缩与定向纠错测试 |
| 发行包 | 解压到项目之外的临时目录。使用该目录中的 EXE、桌面资源和图模块运行。包中无 node_modules、存档、模型密钥、个人设置或测试账本 |
| Deadlock API 公开资料 | 用发行包的采集模块实际取得 6965 版目录。在隔离目录完成版本核对、资料构建和发布，载入 44 名英雄和 173 件商店装备。逐一用空背包的模拟快照检查，44 名英雄均能生成至少三件非主动装备候选及可加点技能。没有读取真实玩家的比赛 |
| [自动推荐](auto-performance.md) | 标准局装备、技能和乱斗选牌接入图。验证进程预热复用、换装延迟、授权、临时网络错误与过期结果拦截 |
| 手动出装 | 真实工作进程调用本地工具，以模拟回复完成检索、暂停、答复、校验和一次发布。核对四次模型请求只检索一次。重复点击、超时后答复、切换执行器后的旧回答均无效 |
| 用户操作 | 验证导出预览、脱敏字段、授权撤销、密钥替换、策略保存和重启。测试替换了原生保存对话框的选址步骤 |
| 局内悬浮窗 | 模拟转播、焦点与窗口边界。通过前后台切换、置顶自检、未知英雄和装备、时钟丢失、预算不足、换人清除、背包刷新。三种宽度下长理由和通知均可显示 |
| MCP | 用发行版从内置样例导出的 580 帧文件启动独立 stdio 服务。六个工具均调用成功，900 秒请求取到 899 秒快照。排除主动装备后拦截铜皮铁骨，武器防护模拟标价 1,600 魂 |
| 评测与脱敏 | [32 个场景，共 46 条离线记录](evaluation.md)全部通过。复核输入摘要与逐条记录，重建的 279 个 LangSmith 节点与预览一致。SDK 模拟接收端逐项核对 279 个请求体，再次运行跳过 279 项，真实外发为零 |

## 仍需实测

- 本机测试时桌面识别到客户端 6965，内置中文资料为 6916。上面的资料验证使用临时数据库，未改变个人设置。首次打开 2.0 建议在「设置」勾选「允许同步公开资料」，等「知识库」确认资料版本后再开局。未接入正在进行的真实比赛，无法确认实际转播、全部背包组合或独占全屏下的可见性。
- 本次没有调用计费模型或向 LangSmith 云端上传。真实配对实验的成本、延迟、云端接收及推荐质量仍待核验。手动出装的 7 个应发布场景中，离线执行 P95 为原流程 30.882 ms、图流程 37.024 ms。原计划的线上延迟和 Token 门槛保留为未评估。
- Electron 对沿用的同步凭据存储接口发出弃用警告。当前锁定版本通过凭据测试，升级 Electron 前需切换异步接口并回归。

## 复查发行包

本次自动推荐更新后的 ZIP 的 SHA-256 为 `99143b0877d40b0e8927770868dbafee0a47bf9b9b1a622ad6fbcecb9b25262d`。在 2.0 目录运行下列命令。测试用临时配置和模拟服务，耗时约两分钟。测试工具使用源码目录中的依赖，受测应用从解压目录加载。

```powershell
$zip = 'release/Deadlock-Planner-2.0-alpha.0-win-x64.zip'
if ((Get-FileHash -LiteralPath $zip).Hash -ne (Get-Content -LiteralPath "$zip.sha256").Split(' ')[0]) { throw 'Hash mismatch' }
$folder = Join-Path ([IO.Path]::GetTempPath()) ('deadlock-check-' + [guid]::NewGuid().ToString('N'))
Expand-Archive -LiteralPath $zip -DestinationPath $folder
$env:PLANNER_TEST_DIST = Join-Path $folder 'Deadlock Planner 2.0-alpha.0'
node scripts/agent-ui-test.mjs --pack
node node_modules/electron/cli.js scripts/check-overlay-layout.mjs --pack
node node_modules/electron/cli.js scripts/sim-game.mjs --quiet-windows --pack
node node_modules/electron/cli.js scripts/sim-game.mjs --quiet-windows --pack --bench-auto
Remove-Item Env:PLANNER_TEST_DIST
```
