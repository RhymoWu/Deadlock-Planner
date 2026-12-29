# Deadlock Planner 3.0-alpha.0

面向 Windows x64 的 Deadlock 局内教练。Python 3.12 和 LangGraph 负责推荐，Electron 将装备、技能、理由和重要日志显示在右上角。当前版本合并了 3.0 正式版前的迁移工作。桌面和发行文件使用 `3.0-alpha.0`，npm 使用 `3.0.0-alpha.0`，Python 使用 `3.0.0a0`。

[Windows 便携版](https://github.com/RhymoWu/Deadlock-Planner/releases/tag/v3.0-alpha.0) · [3.0 架构与测试](docs/migration.md) · [DeepSeek 新旧对照](docs/v3-comparison.md) · [2.0 源码](https://github.com/RhymoWu/Deadlock-Planner/tree/v2.0-alpha.0)

后续开发以本仓库的 `main` 分支为基线。已发布的便携包对应发布标签，分支上的修复可通过源码运行或本地打包使用。

## 玩一局

从托盘退出旧版，下载并完整解压 [Windows x64 免安装包](https://github.com/RhymoWu/Deadlock-Planner/releases/download/v3.0-alpha.0/Deadlock-Planner-3.0-alpha.0-win-x64.zip)，启动 `Deadlock Planner.exe`。请保留同目录的文件。

1. 在「设置」填入模型密钥，检查预算，授权后开启「自动推荐出装、加点和乱斗选牌」。首次安装使用 %APPDATA%\deadlock-planner-v3。升级用户沿用原有 2.0 数据目录和加密授权，勿同时运行。
2. 正常开始对局。程序沿用 Deadlock API 转播采集。若未识别到对局，在「采集与回放」输入比赛号。按 `Alt + Shift + H` 核对英雄与模式。
3. 在游戏右上角查看装备、加点、理由和重要提示。`Alt + Shift + B` 切换显示，`Alt + Shift + P` 自检置顶。隐藏悬浮窗不会停止模型请求。

带“用法 · ”的提示来自本机装备资料，模型原始理由保留在执行记录。详见[局内建议质量复测与已知限制](docs/coach-quality.md)。

| 正常建议 | 同一局面等待时钟同步 |
|---|---|
| ![右上角装备和加点建议](docs/coach-hud.png) | ![上次建议和时钟提醒](docs/coach-notice.png) |

图中为模拟对局。内置知识库为 6916，图中客户端为 6965。建议开局前勾选「设置 → 允许同步公开资料」，在「知识库 → 版本与同步」核对。若已开局，可点击「重新绑定资料」，当前建议会随之清除。当本人、装备或客户端版本无法确认时，程序会给出提示并暂停相关建议。[使用、费用和回退说明](docs/agent-release.md)

## Agent 的执行路径

| 模块 | 当前职责 |
|---|---|
| [采集器](backend/planner/collector.py) | 从 Deadlock API 读取转播流，解析 SSE、玩家和物品变化。桌面侧合并时钟、识别本机槽位并保存脱敏记录 |
| [Python LangGraph](backend/planner/agent.py) | 自动推荐、乱斗选牌、手动出装、加点、问答和更新。自动流程复用预热进程，手动出装可以暂停和恢复 |
| [检索](backend/planner/knowledge.py) 和 [规则](backend/planner/rules.py) | 本地混合检索、购买模拟、路线搜索、装备和技能合法性检查。主进程在发布前再校验当前局面和凭据 |
| [模型调用](backend/planner/gateway.py) | Python 管理请求参数和轮次，桌面负责凭证、HTTPS、取消、全局预算与账本 |
| [LangSmith](backend/planner/evaluate.py) | 默认离线生成脱敏预览，外发需要单独指定摘要并提供密钥 |
| [MCP 复盘](backend/planner/mcp_server.py) | 通过 stdio 提供六个只读工具，只访问内置样例或启动时绑定的单场回放 |

「局内自动推荐」和「手动出装」可以独立选择 2.0 JavaScript 兼容模式。原有窗口、快捷键、悬浮窗和密钥管理均保留。详见[使用说明](docs/agent-release.md)。

## 本地开发

在 Windows x64 上安装 Node.js 24、npm 和 uv。源码默认从 R:\Steam 读取游戏资源，其他路径参见 [game-assets.mjs](app/game-assets.mjs)、[main.mjs](app/main.mjs) 和 [采集器](m0/collector)。

```powershell
uv sync --project backend --python 3.12 --locked
npm ci
node node_modules/electron/install.js
npm run studio
npm test
npm run test:python
npm run eval:python
npm run pack:main
```

[启动DeadlockPlanner.cmd](启动DeadlockPlanner.cmd) 优先运行 `release/Deadlock Planner main` 中的本地构建，找不到时再使用 3.0 发布版或源码。更新主分支后重新运行 `npm run pack:main` 即可刷新本地构建，已发布 ZIP 保持不变。打包时把 PyInstaller 的独立后端复制进 Electron 资源目录。使用发布包无需安装 Python、Node.js 或 uv。

[Python 评测与兼容版基线](docs/evaluation.md) · [本地 MCP](docs/mcp.md) · [原 2.0 评测记录](docs/coach-quality-live.md)

仓库不含个人比赛存档、密钥、原始模型回复和旧版发行包。内置样例使用匿名英雄与装备轨迹，保留相对时间。使用真实模型会产生费用。
