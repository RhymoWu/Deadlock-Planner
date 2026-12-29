import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import pkg from './package.json' with { type: 'json' };

export async function withServer(use) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./server.mjs', import.meta.url))],
  });
  const client = new Client({ name: 'deadlock-replay', version: pkg.version });
  try {
    await client.connect(transport);
    return await use(client);
  } finally {
    await client.close();
  }
}
