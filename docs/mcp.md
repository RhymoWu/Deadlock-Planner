# 3.0 本地 MCP 回放服务

安装源码依赖后，在仓库根目录执行下面的命令之一。客户端应直接启动 Python 解释器，工作目录为 backend，通信方式为 stdio。

```powershell
Set-Location backend
.venv/Scripts/python.exe -m planner.mcp_server
.venv/Scripts/python.exe -m planner.mcp_server --replay "D:\replays\deadlock-replay.json"
```

默认载入内置 580 帧样例。自选文件必须是由桌面端导出的单场 JSON，使用绝对路径。仅保留最近 16 个成功读取的快照。进程退出时清除全部句柄。外部客户端可能把结果转交模型，使用前请核对授权。

## 2.0 JavaScript 兼容服务

服务通过 stdio 启动，每个进程只读一场回放，使用 2.0 自带的装备资料和统计快照。默认打开内置青藤样例，桌面端和游戏都可关闭。服务不调用模型，不读取个人配置或采集目录，也不能操作游戏或发布 HUD。

## 用内置样例试跑

在包含 [server.mjs](../server.mjs) 和 [package.json](../package.json) 的 2.0 项目目录，使用 Node.js 24。首次安装依赖需要联网，安装完成后演示可断网运行。

```powershell
npm ci
node demo.mjs
node demo.mjs --allow-active
node --test server.test.mjs tests/mcp-replay.test.mjs
```

默认演示会取回 15:00 之前最近一帧，排除主动装并改测武器防护。允许主动装时，铜皮铁骨可通过模拟。两条分支使用相同的 6 号位和 899 秒背包。演示使用固定候选，不代表实际推荐质量。

## 配置支持 stdio 的客户端

下例适用于使用 `mcpServers` 配置的客户端。按本机路径修改脚本位置。若客户端找不到 Node.js，将 `command` 改成 node.exe 的绝对路径。客户端启动服务，标准输出仅用于协议。

```json
{
  "mcpServers": {
    "deadlock-replay": {
      "command": "node",
      "args": ["C:/Projects/Deadlock-Planner/server.mjs"]
    }
  }
}
```

连接后可以直接向客户端提问。

> 请用 Deadlock 复盘工具查看 15:00 时 6 号位的现有装备和技能。对比铜皮铁骨与武器防护的标价、占用主动位和合成材料，给出装备机制的证据 ID。实际支付金额未知时请保留未知。

## 切换到个人存档

1. 在 2.0 桌面端打开「采集与回放」，从「本机转播存档」选择一场，点击「导出复盘数据」。
2. 核对预览中的帧数、时间范围和玩家槽位数，确认后点击「保存到本机」。导出覆盖这场回放中的所有有效槽位。执行记录页的指标文件不能用作回放。
3. 仅向受信任的客户端提供文件。将上面配置中的 `args` 换成下方数组，关闭原连接并重新启动服务。示例中的文件位置需替换。

```json
[
  "C:/Projects/Deadlock-Planner/server.mjs",
  "--replay",
  "D:/Replays/deadlock-replay.json"
]
```

**隐私边界**　[导出模块](../app/replay-export.mjs)只保留局内秒数、版本、模式，以及各槽位的英雄、队伍、装备、技能等级、击杀、阵亡、助攻、净资产。没有账号、比赛号、真实时间、偏好或密钥。英雄组合与对局轨迹仍可能用于识别比赛。外部客户端可能把工具结果发给其模型服务。停止连接后，移除配置中的文件参数即可在下次启动恢复内置样例，已保存的 JSON 文件仍在本机。

加载器只接受本机绝对路径下的单个普通 JSON 文件，格式为 `deadlock-replay-v1`，最大 32 MiB、18,000 帧。额外字段、非法值、符号链接或格式不符会导致启动失败，避免误用其他数据。工具调用不能指定文件路径、切换比赛或请求实时数据。

## 六个工具的调用顺序

先调用 `get_match_state`，取出返回值 `structuredContent.snapshotId`。下面表格其余各行都需再传这个字段。每次成功查询状态会生成新句柄，同一连接只保留最近 16 个。跨连接、被淘汰或重启后需要重新取帧。

| 工具 | 示例参数（省略句柄） | 输出要点 |
|---|---|---|
| `get_match_state` | `{"atSec":900,"slot":6}` | 1–12 号位，返回不晚于查询时间且包含该槽位的最新帧。缺帧时请检查实际 `gameSec`，不会使用未来数据 |
| `get_player_build` | `{}` | 已有装备、四个技能等级、三类投入和主动位。未知装备保留 ID，背包缺失或含未知物品时投入为 null |
| `search_item_knowledge` | `{"query":"铜皮铁骨","scope":"item","topK":3}` | 名称、机制、证据 ID、资料版本与适用范围，最多 5 条。可选范围为 item、hero、skill、scenario、rule、all |
| `get_item_statistics` | `{"view":"timing","heroId":20,"itemIds":[1378931225]}` | timing 统计使用该英雄的购买者，against 统计对阵该英雄的购买者。返回 Unix 秒时间窗、平均购买秒数、样本量和观察性胜率。少于 200 场标记低样本，未指定装备时省略低样本，最多 8 条 |
| `simulate_purchase` | `{"itemIds":[1378931225],"noActive":false}` | 顺序模拟 1–3 件装备。可选 `imbueTarget` 为 0–3 号已解锁技能。返回标价、消耗组件、剩余格子、各色投入与主动位，`actualCost` 为 null |
| `compare_builds` | `{"routes":[{"itemIds":[1378931225]},{"itemIds":[805079544]}],"noActive":true}` | 同一背包独立模拟 2–4 条路线，按输入顺序返回成功结果或各自失败步骤。示例的第一个候选触发 `FORBIDDEN_ACTIVE`，第二个标价 1,600 魂 |

**版本与缺失值**　每个成功结果都包含回放版本 `clientVersion`、资料版本 `knowledgeVersion`、`knowledgeId` 和 `compatibleOnly`。版本未知或不匹配时，可查快照与参考资料。只有在明确接受参考版本的规则时，才向模拟或对比工具额外传 `allowReference: true`。未知装备或缺失背包仍会阻止模拟。历史统计、模拟和路线比较仅支持标准模式。模拟不推算真实支付、DPS 或胜率增益。

工具出现领域错误时检查 `isError` 与 `structuredContent.error`。常见值包括 `NO_FRAME`、`UNKNOWN_SLOT`、`INVALID_SNAPSHOT`、`VERSION_MISMATCH`、`UNKNOWN_INVENTORY`、`NEED_IMBUE_TARGET`。输入字段或类型错误会由 SDK 返回校验消息。对比工具允许部分路线失败，请逐条检查 `rows`。
