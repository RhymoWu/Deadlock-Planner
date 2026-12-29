import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { buildReplayExport, loadReplayExport } from './app/replay-export.mjs';
import { unpackTrends } from './app/knowledge/trends.mjs';
import { registerReplayTools } from './mcp-tools.mjs';
import pkg from './package.json' with { type: 'json' };

const asset = name => new URL('./app/' + name, import.meta.url);
const unpack = name => JSON.parse(gunzipSync(readFileSync(asset(name))));

function selectReplay(args) {
  if (!args.length) return buildReplayExport({ source: 'sample', frames: unpack('sample.gz') });
  if (args.length === 2 && args[0] === '--replay') return loadReplayExport(args[1]);
  throw Error('USAGE: node server.mjs [--replay <absolute-file.json>]');
}

const { frames } = selectReplay(process.argv.slice(2));
const server = new McpServer({ name: 'deadlock-replay', version: pkg.version });
registerReplayTools(server, frames, unpack('seed.gz'), unpackTrends(asset('trends.gz')));
await server.connect(new StdioServerTransport());
