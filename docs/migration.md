# Deadlock Planner 3.0-alpha.0 的架构与验收

用户仍可通过 Windows 托盘启动，使用 Deadlock API 获取对局，在游戏右上角查看装备、加点、理由和日志。Windows x64 发行包带有独立 Python 运行时。本次所有迁移使用同一预发布版本，2.0 可从原发布标签恢复。

## 一条推荐如何上屏

1. Windows 进程识别游戏和对局。[转播订阅](../m0/collector/broadcast.mjs)为玩家、时钟、选牌流启动 [Python SSE 读取器](../backend/planner/collector.py)。读取器只访问固定的 Deadlock API 地址，解析转播事件、处理乱序玩家行并保留整数精度。桌面侧将身份用于识别本人槽位，合并流、处理断线、归档、窗口焦点和快捷键。
2. [调度器](../app/agent/auto-schedule.mjs)合并短时间内的变化。主进程绑定当前局面、知识版本、推荐有效期和授权，发送至隔离的工作进程。自动推荐复用预热的 [Python 后端](../app/agent/python.mjs)，不为每次换装新建解释器。两个进程以换行分隔的 JSON 交换消息，不监听本机端口。
3. [LangGraph](../backend/planner/agent.py)管理工具路由、调用和重试预算、纠错、验证与本地提交。自动推荐禁止追问，当轮验证通过后可立即提交。手动出装使用内存检查点和 interrupt/resume，补充条件后令旧路线和旧凭据失效。检查点不会跨应用重启。
4. [对局状态](../backend/planner/state.py)、[检索与统计](../backend/planner/knowledge.py)、[规则](../backend/planner/rules.py)和[模型请求策略](../backend/planner/gateway.py)由 Python 执行。JavaScript 适配层仍负责组装教练上下文与工具契约、核对引用、中文语义约束和纠错提示。桌面网关独立检查调用参数，持有 Windows 授权密钥，执行 HTTPS 请求和预算记账。密钥不进入 Python 进程或模型上下文。
5. [提交逻辑](../app/agent/commit.mjs)重新检查局面、时效、决策摘要和证据，再通知 HUD。显示层可用带有「用法 · 」标记的资料提示解释被动护盾，保留执行记录中的原始理由。显示提示不产生模型调用。

工作进程启动失败时，只允许在首次模型请求前切换执行器。自动推荐最多等待预热 950 毫秒，之后可在后台完成预热。手动和自动出装均保留 2.0 JavaScript 图与原流程。升级用户继续使用既有的设置、用量和对局目录，两个版本不应同时运行。

## 3.0-alpha.0 发布时的验收记录

| 项目 | 结果 |
|---|---|
| Node.js 回归 | 234 项通过，涵盖调度、重试、撤销、证据、界面、兼容流程和脱敏 |
| Python 回归 | 11 项通过，包含真实 stdio MCP 客户端和六个只读工具、句柄失效、暂停恢复、状态过期、检索、计费及 SSE 解析 |
| 混合检索 | 30 个正例全部命中前五，3 个负例全部拒答，MRR 0.9567 |
| JavaScript 兼容基线 | 32 个用例、46 次执行、279 个脱敏追踪节点，零失败、零上传 |
| 历史对局 | 220 条中有 219 条提供所需的初始回放材料。两版在发布或拦截结果、已发布决策和各轮请求字节数上的差异为零。95 条直接发布，其他记录包含缺少后续回答和被新规则拦截的情况 |
| Electron 桌面 | 独立临时配置通过授权、回放预览、追问恢复、超时、重启和撤销。模拟对局验证右上角 HUD、切换焦点、同一 tick 换装、过期结果、断线和回退 |
| 本机通信 | 36,000 字节请求与短确认，预热 10 次后测量 200 次，往返 P95 0.131 毫秒。单次进程冷启动约 1.04 秒，已从常规请求路径中移出 |
| 模拟换装 | 固定 30 毫秒模型延迟，首次启用到显示 906 毫秒，预热后 12 次换装到显示中位数约 275 毫秒，P95 284 毫秒。含触发合并时间 |
| 真实 DeepSeek | [独立纠错与新旧对照](v3-comparison.md)，不含新开一场游戏的转播等待 |

本次没有连接正在进行的真人对局。网络链路在真实模型请求中验证，游戏转播使用归档和模拟事件。日常实时性还受转播延迟、资料版本与模型响应波动影响。原 2.0 架构图和测试记录保留为历史材料。

## main 分支的后续修复

追问恢复前复核原始局面、有效期和回答，禁止自动任务进入手动提交流程。预热的 Python 进程意外退出时会注销工作进程。只有在模型请求尚未发出且收到新一帧时，才会为后端退出安排一次重试。两个执行器的启动失败等待时间互相独立。工作进程在切换资料索引或移除统计快照后同步更新 Python 缓存。

## 开发验证

在仓库根目录按 README 安装依赖后运行以下命令。涉及 Electron 的步骤需 Windows 桌面会话。

~~~powershell
npm test
npm run test:python
npm run eval:python
node scripts/verify-baseline.mjs
npm run pack:main
node scripts/agent-ui-test.mjs --pack --main
node node_modules/electron/cli.js scripts/sim-game.mjs --pack --main --quiet-windows
node node_modules/electron/cli.js scripts/sim-game.mjs --pack --main --bench-auto --quiet-windows
node scripts/bench-python-ipc.mjs --main
~~~

历史数据仅保存在原用户本机。开发者在持有同一批历史记录、对应版本的公开目录和两份发行包时，可在并列的 v2 与 v3 目录下复现实验。源码提供 [历史回放](../scripts/verify-python-history.mjs)、[桌面对照](../scripts/bench-quality-live.mjs) 和 [显示复测](../scripts/verify-migration-hud.mjs)。带 --migration --check 的桌面对照不调用模型。改用 --migration --live --full 会实际计费，默认拒绝覆盖已有账本。
