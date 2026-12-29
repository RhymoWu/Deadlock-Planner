import { replay } from './replay.mjs';
import { withServer } from './client.mjs';
import { createInterface } from 'node:readline/promises';
import pkg from './package.json' with { type: 'json' };

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || !['--allow-active', '--ask'].includes(args[0]))) {
  throw new Error('Usage: node demo.mjs [--allow-active | --ask]');
}
console.log(`Deadlock Planner ${pkg.displayVersion}  ·  内置回放 15:00  ·  6 号位`);
const result = await withServer(client => replay(client, async ({ gameSec, question }) => {
  console.log(`读取第 ${gameSec} 秒的快照。LangGraph 已暂停。`);
  if (args.includes('--ask')) {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log(question + '  输入 1 排除，输入 2 允许。');
      for await (const line of lines) {
        if (['1', '2'].includes(line.trim())) return line.trim() === '1';
        console.log('请输入 1 或 2。');
      }
      throw new Error('未收到回答，已结束演示。');
    } finally {
      lines.close();
    }
  }
  const exclude = !args.includes('--allow-active');
  console.log(`${question}  预设回答「${exclude ? '是' : '否'}」`);
  return exclude;
}));
console.log(result.blocked ? '铜皮铁骨触发 FORBIDDEN_ACTIVE，改测武器防护。' : '允许主动装备，模拟购买铜皮铁骨。');
console.log(`目录标价 ${result.purchase.listTotal} 魂，购买后占用 ${result.purchase.activeSlots} 个主动位，实付未知。`);
console.log('MCP 调用顺序', result.calls.join(' → '));
console.log('LangSmith 本地预览', result.trace.name, '/', result.trace.children.join(' → '));
console.log('本次仅验证固定案例。未请求大模型、发布 HUD 或上传追踪。');
