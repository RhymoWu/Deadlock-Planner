# 3.0 Python 评测与 LangSmith

在仓库根目录执行 `npm run eval:python`，对固定检索集分别运行词法、向量与混合检索，报告 Recall@5、MRR、无匹配拒答与版本错误。开发机已完成真实对照时可以加 `-- --include-comparison`，此时要求完整配对、账单和运行时标记。

默认只生成 `.work/python-preview.json` 和 SHA-256。预览使用固定字段，排除对局 ID、提示词、装备明细、自由文本、工具参数、原始响应与凭据。若确需发送，先审核文件，再单独设置 LANGSMITH_API_KEY 并在相同命令后加 `--upload-sha256 <摘要>`。程序只向 LangSmith 项目 deadlock-planner-evals 创建一条汇总记录。桌面进程不会开启云端追踪。

[对照方法与结果](v3-comparison.md) · [推荐链路验收](migration.md)

## 3.0-alpha.1 反馈与个人记忆回归

使用内置样例、临时本地档案和模拟模型，不发送对局。下列命令在 Windows x64 源码目录执行，发行包测试需先执行 `npm run pack`。

```powershell
node --test tests/long-memory.test.mjs tests/personal-feedback.test.mjs tests/overlay-input.test.mjs tests/local-page.test.mjs
node scripts/agent-ui-test.mjs --pack
node node_modules/electron/cli.js scripts/sim-game.mjs --pack --quiet-windows --prewarm --feedback
node node_modules/electron/cli.js scripts/sim-game.mjs --pack --quiet-windows --prewarm
node node_modules/electron/cli.js scripts/sim-game.mjs --pack --quiet-windows --bench-auto --check-fallback
```

反馈测试先检查系统光标隐藏时无法投票，然后验证点赞不额外请求模型，踩第三件时前两件保留，末位替换，三件的推荐度从 62%、22%、16% 更新为 37%、32%、31%。测试另行模拟模型漏掉保留装备。Python 和 JavaScript 执行路径均拒绝首次提交，校验第二份方案后才发布。

记忆测试覆盖同局重连、防重复结算、档案隔离、时间衰减、按英雄与阶段召回，以及关闭摘要外发。历史建议离线复核中，220 条记录有 219 条可比较，两个执行器的结果一致，另 1 条缺少完整回放。固定检索集包含 30 个正例、3 个拒答例，混合检索 Recall@5 为 30/30，MRR 为 0.957，3 个拒答例都正确拒答。这些指标衡量检索和执行一致性，不能推断实战胜率或付费模型延迟。

## 保留的 JavaScript 出装评测与 LangSmith 导出

本页的配对任务评测手动出装。局内推荐的对照数据请看[自动推荐性能和故障测试](auto-performance.md)。

在源码根目录使用 Node.js 24。运行评测和导出是两个独立操作。离线测试不需要密钥，评测进程不会接入桌面账户、游戏、个人数据库或 HUD。

## 1. 复现基线

```powershell
node evaluate.mjs --offline --experiment comparison01
node export-langsmith.mjs --offline --experiment comparison01
node --test tests/eval.test.mjs
```

不指定 `--experiment` 时评测自动生成新名称。名称只用字母、数字、下划线或连字符。同名目录已存在时停止，保留历史结果。单例可用 `node evaluate.mjs --offline --case E01`。

每次运行在 `.work/evals/<实验名>/` 保存三个文件。

- `manifest.json` 固定知识包、统计时间窗、提示词版本、依赖锁、样本和预算。真实模型组还记录抽样顺序、帧摘要及模型名。
- `runs.jsonl` 每行记录一个任务及其步骤、状态、预算差分与耗时。旧执行器在澄清后重启的子任务合并到原任务。不同引擎的同一用例共享编号。
- `summary.json` 分开统计配对任务、非配对任务和检索。实际完成的引擎、失败码、未完成数均可核对。云端预览另存于 `langsmith/preview.json`。

本次随版本保存的实验号为 `78d4541f-66a6-4d6b-a0b4-639b1183fe69`。可核对[输入清单](baseline/manifest.json)、[逐项记录](baseline/runs.jsonl)、[汇总](baseline/summary.json)和 [LangSmith 脱敏预览](baseline/langsmith/preview.json)。预览含 46 个根节点和 233 个子节点，外发 0 条。已保留[本轮改进前的基线](baseline-before-quality/manifest.json)和[更早的实验数据](baseline-before-coach/manifest.json)。手动出装的提示词版本仍为 6，自动推荐使用版本 8，见[局内复测](coach-quality.md)。

采用脚本化响应，实际调用本地工具、LangGraph 与主进程共用的[发布检查](../app/agent/commit.mjs)。原 24 例全部通过。B01、B02、B10、D01、D02、D04 和下列 8 个新场景双路执行，其他 18 例沿用旧执行器，合计 46 条记录。

| 配对任务指标 | legacy | graph |
|---|---:|---:|
| 断言通过 | 14/14 | 14/14 |
| 至少一次通过工具校验 | 10 | 10 |
| 预期发布且成功写入隔离会话 | 7/7 | 7/7 |
| 其中未经纠错 / 经纠错 | 6 / 1 | 6 / 1 |
| 应拦截却发布 / 重复发布 | 0 / 0 | 0 / 0 |
| 两个有效澄清任务合计重复读取 | 2 | 0 |
| 预期发布任务执行 P95，7 例，含首次运行 | 28.605 ms | 39.378 ms |
| 同一进程后续 6 例执行 P95 | 28.605 ms | 23.198 ms |

两个引擎共享索引。混合检索命中 30/30 个正例，MRR 为 0.9567，3 个负例全部拒绝，跨版本错误为零。逐模式结果见 `summary.json` 的 `retrieval`。离线门槛为混合召回率至少 90%、负例全部拒答、版本误用为零。

此次图执行的 P95 更高。仅 7 个预期发布任务时，最近秩法 P95 就是最大观测值，容易受首次初始化影响。`first` 为各引擎首个预期发布任务，`warm` 为同进程后续任务，均不含程序加载及桌面 worker 启动。无真实网络响应或玩家思考时间，无法推断线上速度、Token 节省或实战收益。

## 2. 负例与成功标准

| 用例 | 预期结果 |
|---|---|
| E01、E02 | 先查询物品，暂停后回答禁止或允许主动装。旧执行器重查一次，图复用仍有效的证据，均只发布一次 |
| E03 | 等待中更换回放帧，拒绝旧回答 |
| E04 | 通过校验后保留证据编号但篡改引用内容，发布复核拦截 |
| E05、E08 | 校验后撤权或换局，禁止发布 |
| E06 | 预算不足，在发送模型请求前终止 |
| E07 | 首次提交成功，再次提交被拒绝，发布事件只有一个 |

D04 保留等待与隐私检查，额外用 `node --test --test-name-pattern "D04 duplicate" tests/eval.test.mjs` 验证旧问题点击和重复点击均不会再次恢复。

`validated` 统计工具通过次数。只有通过共用提交检查、写入隔离 Session 并发出一次 `decision.published` 才计成功发布。重复读取比较同一快照在回答前后成功执行的工具和键排序后的参数。会随主动装备限制而改变结果的 `scope=all` 检索排除在外。

## 3. 真实模型配对入口

此步骤会向选定的模型服务商发送对局上下文并可能产生费用。先在当前进程独立设置 `PLANNER_EVAL_KEY`、`PLANNER_EVAL_PROVIDER`（deepseek 或 openai）、`PLANNER_EVAL_CONSENT=yes`、`PLANNER_EVAL_CALLS`、`PLANNER_EVAL_TOKENS`。后两项是整个实验的请求和 Token 总预算，按两个引擎分别向下取半。每次重新评测都会建立新账本。只有配置真实服务商且提供 `--budget-profile approved` 才会调用模型。`--offline` 与真实模型模式同时指定时直接拒绝。

```powershell
node evaluate.mjs --provider configured --budget-profile approved --seconds 900 --slot 6 --repeat 1
node evaluate.mjs --provider configured --budget-profile approved --archive game1.json --archive game2.json --archive game3.json --seconds 300,600,900,1200,1500 --slot 6 --repeat 2
```

第一行选用内置样本，两个引擎各执行一次。第二行要求提供三个已获授权的 `deadlock-replay-v1` 脱敏导出文件，各取五帧，重复两次，共 60 任务。每个任务可能包含多次模型调用。按请求时刻选不晚于该秒且包含所选槽位的最后一个标准局快照。缺失、重复、版本不兼容或无法构造上下文时，在第一笔付费调用前停止。固定问题为“不要主动装备。根据局面推荐下一件装备，说明理由。”仅自动选择与该限制明确匹配的首个选项，无法确认时停止该任务。

同一对使用相同快照、模型设置和任务预算，按用例交替执行顺序。对每个引擎的隔离账本做前后差分，`settled` 只统计输入和输出，`pending` 单列未结算预留。余额不足或任务中断均保留记录。两个引擎的预期发布任务全部成功且均无未结算请求时才比较执行 P95 与平均 Token 是否分别低于旧版的 110% 和 105%。本次仅通过模拟 HTTP 验证真实模型入口。

## 4. 预览及授权导出

仅导出开发评测结果。在预览前通过 `PLANNER_LANGSMITH_PROJECT` 指定目标项目名。未指定时只能预览测试项目。查看 `langsmith/preview.json` 中的运行树和命令输出的 `digest`。预览阶段无需密钥。

```powershell
node export-langsmith.mjs --experiment comparison01 --offline
```

确认数据后再独立配置 `PLANNER_LANGSMITH_CONSENT=yes` 和 `PLANNER_LANGSMITH_KEY`。密钥留在进程环境中。将下列占位符替换为刚刚预览的完整摘要。

```powershell
node export-langsmith.mjs --experiment comparison01 --send <完整摘要>
```

SDK 使用固定的 LangSmith 美国区 API 地址。仅发送项目及运行树所需的 ID、父子关系和时间戳，另含匿名用例序号、引擎、任务、提示词版本、受限步骤名、状态、耗时、计数和结算用量。工具参数、结果全文、账号、问题、路径、模型输出和 SDK 自动元数据不得出现在请求体。出口会比较 SDK 序列化后的数据与批准内容。项目、数据或摘要改变需重新预览。模型授权和导出授权不能互相替代。

每次成功提交的根或子节点分别写入本地回执。重跑跳过已确认的节点。超时不自动重试，先检查远端是否已收到这个稳定的节点 ID。网络中断时无法保证远端恰好接收一次。导出失败不修改原始三份文件。本次只用模拟接收端验证载荷、超时和重复导出，未连接云服务。
