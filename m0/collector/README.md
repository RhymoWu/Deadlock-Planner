# Deadlock Planner · Deadlock API 采集

桌面端使用 [Deadlock Planner](../../docs/agent-release.md) 自动收集对局数据。以下命令适用于独立的 Deadlock API 采集器。运行环境为 Node.js 24，自动模式还需要 Windows PowerShell 和 Steam。

## 启动

- 结算后留出至少 3 分钟接收转播尾段，等待“已保存”。按 Ctrl+C 停止。赛后接口可能比转播晚，未完成任务在下次自动启动时恢复。若下一局提前开始，优先订阅新局。
- 在项目根目录运行以下命令。指定比赛号时跳过本机进程、账号、游戏文件检测和启动游戏。请替换成实际比赛号和版本，同一场不要并行运行两份。

~~~powershell
# 纯 API 直播。每 5 分钟检查是否已结算，结果可用后留 3 分钟再结束
node m0/collector/collector.mjs --live-id 123456789 --version 6916
# 仅按比赛号获取公开赛后记录，重新导出对应目录
node m0/collector/collector.mjs --match 123456789 --version 6916
# 读取已保存的直播记录
node m0/collector/status.mjs 123456789
# 自动监听但不启动游戏
node m0/collector/collector.mjs
~~~

## 来源和时序

|阶段|数据来源及处理|
|---|---|
|定位|自动模式从新增的 console.log 票据提取比赛号，读取 reconnect.dat 的修改时间标记起止、steam.inf 确定版本。本机 Steam 账号仅在内存中比对归属。不上传账号、票据、日志或截图。游戏写出的日志可能含私人信息，不要直接分享。自动模式按运行中的游戏进程定位日志，启动及手动模式通过注册表和 Steam 游戏库发现安装目录。可用 --steam 指定 Steam 目录，--game 限定 Deadlock 根目录。|
|找不到比赛号|连接期间查询 matches/active，在本地匹配账号和开始时间。公开列表覆盖有限。未找到则记录 broadcast_no_id，尝试按赛后时间窗补全。不能把任意一场公开赛当作本局。|
|直播|GET /v1/matches/demo/live/query，分别订阅 CCitadelPlayerController 和 CCitadelGameRulesProxy。玩家数据按 tick 处理，变化时写入，约每 2～3 秒更新汇总。仅解码槽位 1～12。已验证标准模式。|
|时钟|以广播时钟锚点、暂停标志和每秒 64 tick 估算广播游戏时间。锚点缺失或超过 20 秒时留空。纯 API 模式没有本地独立时钟，localSec 和 delaySec 为空。历史报告中的 37 秒是旧局实测，不能当作当前延迟。|
|重试|未就绪、掉线逐步退避，最长常规间隔 180 秒。429 至少等待 5 分钟，遵守更长的数字 Retry-After。扩展查询遇到 400 时改用基础查询。401/403 不反复请求。不会切换到截图、其他插件或填造数据。|
|赛后|matches/{id}/metadata 返回全员统计、装备事件、技能、伤害、死亡和目标数据，具体内容取决于 API 返回。自动模式仅保存归属匹配的结果。手动指定比赛号无需归属验证。|
|目录|/v1/assets/steam-info、heroes、items，使用客户端版本缓存。无法确认目录时保留原始 ID，未知等级留空。手动模式不传版本时按当前版请求，历史局应指定真实版本。|

## 数据字典与限制

|字段|含义与限制|
|---|---|
|slot、hero、level、net、kills、deaths、assists|玩家槽位、英雄、等级、总经济和 KDA。玩家槽位不代表本人。|
|items、itemNames|当前装备 ID 和目录名称。空数组表示返回空栏，null 表示缺失。短暂撤销、合成和替换不能单靠快照推断真实操作。|
|skills、upgrades、levels|原始技能 ID、升级码及主技能一至四的档位。按同版本 signature1～4 匹配 ID。-1 为锁定，0 为解锁，1～3 为强化，null 为未知。|
|team、lane、teams|广播阵营和分路原码。直播阵营编号与赛后编号不直接等同。每队收齐六人的 net 后求和。|
|balance、apNet|m_iGold、m_iAPNetWorth，已收到数值。商店实际可用金额仍需核对，AP 总值不能当作未花技能点。|
|alive、lastHits、denies、heroDamage、healing、selfHealing、objectiveDamage|存活、补刀、反补、英雄伤害、治疗、自疗、目标伤害。扩展字段尚未逐项做全局对账。|
|ultimateTrained、ultimateStart、ultimateEnd|大招学习状态和冷却时间原值。广播有延迟，不能保证此刻可用。|

**无法直接取得** 本机此刻的精确画面时钟、界面交互、商店所选标签、鼠标悬停、玩家意图和无转播时的完整局内过程。**尚未接入或验证** 乱斗候选和重选、精确剩余技能点、分伤害类型的实时承伤明细、全部普通技能冷却。API schema 中有商店区域和乱斗候选相关字段，区域状态不能证明打开了商店。

## 输出和校验

每局目录是 `m0/matches/<比赛号>/`。查看 probe.jsonl 中的接入阶段以及 broadcast_disconnect 的 kind 和 status。玩家流与时钟流分别处理，时钟中断时玩家数据可能仍有更新。

- broadcast.jsonl 追加原始字段变化、快照时间和状态。broadcast-latest.json 保存最近收到的各槽位、四技能和队伍汇总。缺少最新文件表示尚无玩家数据。
- broadcast-report.json 保存可用快照与赛后装备对比，跳过预热与装备变更前后两秒。rosterBasis 指示所列数据来自最后一个可对齐的局内快照还是最后一次接收。游戏结束后的广播仍可能变化，最终结算以 match.json 为准。
- match.json、timeline.json、timeline.csv、stats.csv、index.html 和 done.json 保存赛后数据与时间线。缺失直播的对局仍可单独有赛后文件。历史直播记录不会由赛后结果伪装补齐。
- [接口说明](https://api.deadlock-api.com/docs) · [完整接口定义](https://api.deadlock-api.com/openapi.json) · [广播字段结构](https://api.deadlock-api.com/v1/matches/demo/schema)

默认回归请在项目根目录运行 `npm test`。采集目录里的独立历史测试还需要本机比赛记录、计分板或 Overwolf 测试文件，仓库中不包含这些个人存档与旧版程序。示例中的数字是占位符。
