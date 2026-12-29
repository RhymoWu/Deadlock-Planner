# Deadlock Planner 2.0-alpha.0

Windows x64 局内教练。本仓库包含独立的桌面应用、采集器、知识库、评测和 MCP 复盘工具。面向用户的版本名为 **2.0-alpha.0**，npm 清单及协议元数据使用兼容 SemVer 的 `2.0.0-alpha.0`。仓库仅维护当前 2.0 版本。

[下载 Windows x64 版](https://github.com/RhymoWu/Deadlock-Planner/releases/tag/v2.0-alpha.0) · [架构图](docs/architecture.png) · [DeepSeek 实测](docs/coach-quality-live.md)

## 玩一局

从托盘退出旧版，下载并完整解压 [Windows x64 免安装包](https://github.com/RhymoWu/Deadlock-Planner/releases/download/v2.0-alpha.0/Deadlock-Planner-2.0-alpha.0-win-x64.zip)，启动 `Deadlock Planner.exe`。请保留同目录的文件。

1. 在「设置」填入模型密钥，检查预算，授权后开启「自动推荐出装、加点和乱斗选牌」。新安装的 2.0 使用独立的 `%APPDATA%\deadlock-planner-v2`，不读取 1.x 的密钥、授权和个人存档。
2. 正常开始对局。程序沿用 Deadlock API 转播采集。若未识别到对局，在「采集与回放」输入比赛号。按 `Alt + Shift + H` 核对英雄与模式。
3. 在游戏右上角查看装备、加点、理由和重要提示。`Alt + Shift + B` 切换显示，`Alt + Shift + P` 自检置顶。隐藏悬浮窗不会停止模型请求。

带“用法 · ”的提示来自本机装备资料，模型原始理由保留在执行记录。详见[局内建议质量复测与已知限制](docs/coach-quality.md)。

| 正常建议 | 同一局面等待时钟同步 |
|---|---|
| ![右上角装备和加点建议](docs/coach-hud.png) | ![上次建议和时钟提醒](docs/coach-notice.png) |

图中为模拟对局。内置知识库为 6916，本机客户端为 6965，已在隔离目录验证 6965 公开资料可同步。建议开局前勾选「设置 → 允许同步公开资料」，在「知识库 → 版本与同步」核对。若已开局，可点击「重新绑定资料」，当前建议会随之清除。当本人、装备或客户端版本无法确认时，程序会给出提示并暂停相关建议。[使用、费用和回退说明](docs/agent-release.md)

## 2.0 的 Agent 功能

| 功能 | 使用方式 | 边界 |
|---|---|---|
| [LangGraph 自动推荐](app/agent/auto-graph.mjs) | 「设置 → 局内自动推荐」默认选择「LangGraph · 实时」。自动出装、加点与乱斗选牌均走图 | 提前加载并复用进程，合并短时间内的多次换装，不弹出澄清。可独立切回原有流程。[延迟和故障测试](docs/auto-performance.md) |
| [LangGraph 手动出装](app/agent/graph.mjs) | 「对局 → 出装路线」可以[回答澄清问题](docs/agent-clarify.png)，在同一任务继续 | 保留检索和预算，重验候选。「设置 → 手动出装 → 原有流程」可回退。单独的手动技能、选牌、问答和更新继续走原流程 |
| [LangSmith 评测](docs/evaluation.md) | 对相同任务比较两个执行器，先检查[脱敏预览](docs/baseline/langsmith/preview.json) | 桌面端只导出本机指标。开发评测的上传需单独授权、密钥、项目名及预览摘要 |
| [MCP 复盘](docs/mcp.md) | 从「采集与回放」预览并保存单场回放。外部客户端经 stdio 调用六个只读工具 | 仅访问绑定的回放和本地资料。无法操作实时 HUD。对局轨迹仍可能识别比赛 |

[真实 DeepSeek 纠错与配对测试](docs/coach-quality-live.md) · [局内推荐四项优化与回放结果](docs/coach-optimizations.md) · [架构图](docs/architecture.png) · [暂停与恢复时序](docs/resume.png) · [离线评测结果](docs/baseline/summary.json) · [真实对局与 DeepSeek 历史调用分析](docs/deepseek-auto.md) · [交付验证](docs/validation.md)

## 开发与复现

本项目默认从 `R:\Steam` 读取本机游戏文件。Steam 安装路径不同时，请检查 `app/game-assets.mjs`、`app/main.mjs` 和 `m0/collector` 下的路径设置。离线演练无需连接游戏。

源码安装依赖后可以双击 [启动DeadlockPlanner.cmd](启动DeadlockPlanner.cmd)。本机有已打包的 2.0 时优先启动该版本。

在本目录使用 Windows x64 和 Node.js 24。桌面 ZIP 自带运行时，评测和 MCP 仅在源码目录运行。

```powershell
npm ci
npm test
npm run studio
```

`npm run studio` 从样例开始。退出演练后可用 `npm start` 打开自动采集。下方离线验证无需模型密钥，实验名需要唯一。

```powershell
node demo.mjs --ask
node scripts/verify-baseline.mjs
node scripts/bench-auto.mjs --repeat 30 --warmup 5
node evaluate.mjs --offline --experiment comparison01
node export-langsmith.mjs --offline --experiment comparison01
npm run pack
```

下载后可用 [SHA-256 文件](https://github.com/RhymoWu/Deadlock-Planner/releases/download/v2.0-alpha.0/Deadlock-Planner-2.0-alpha.0-win-x64.zip.sha256) 核对对应的 ZIP。开发评测输出在 `.work/evals`，发布时排除了这个目录。

历史配对实验依赖本机归档的比赛记录和旧版构建。公开仓库不包含这些文件。内置演示样例保留匿名的英雄与装备轨迹，时间为相对时间。公开的真实 API 测试报告记录改名前的构建，对应校验值与本次重新打包的文件不同。
