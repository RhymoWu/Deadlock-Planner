import '../offline.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// These are the two desktop releases, including their separate workers and HUDs.
export const hashes = {
  legacy: '2301b0c768fc5fde5c2304d7b3cc268a847ad6b0aff2070cd3aa698007c3f7ac',
  graph: '91ed77d3da5dcc01e29fa23eb15786c40aa4adf2313beae978e32d7d79ee75be',
  beforeQuality: '99143b0877d40b0e8927770868dbafee0a47bf9b9b1a622ad6fbcecb9b25262d',
};
const base = fileURLToPath(new URL('../', import.meta.url));


async function load(label, work, original = false, migration = false) {
  const engine = label === 'legacy' ? 'legacy' : 'graph';
  // Historical comparisons use the exact archived ZIP and its original folder name.
  const legacyName = !migration && (label !== 'optimized' || original);
  const version = migration && label==='optimized' ? '3.0-alpha.0' : '2.0-alpha.0';
  const brand = legacyName ? 'Banner' : 'Planner';
  const resources = 'Deadlock '+brand+' '+version+'/resources/app';
  const archive = 'Deadlock-'+brand+'-'+version+'-win-x64.zip';
  const backup = join(base, 'release', 'before-coach-optimizations', archive);
  const path = migration ? join(base,label==='optimized'?'.':'../v2','release',archive) : label === 'beforeQuality' ? join(base,'release','before-advice-quality',archive) :
    label === 'graph' && existsSync(backup) ? backup :
    join(base, 'release', label === 'legacy' ? 'before-auto-graph' : '', archive);
  const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (migration || label === 'optimized') {
    // Only a distinct release with a matching build manifest may join the pair.
    const manifest = readFileSync(path + '.sha256', 'utf8').trim().split(/\s+/);
    if (manifest.length !== 2 || manifest[0] !== sha256 || manifest[1] !== archive ||
        (migration && label==='beforeQuality' && sha256!=='80f6e64fea71ba8c452f28d45adf53b86d2ec8d370729eb2c3931570d1a757eb') || Object.values(hashes).includes(sha256)) throw Error('BUILD_HASH_MISMATCH');
  } else if (sha256 !== hashes[label]) throw Error('BUILD_HASH_MISMATCH');
  const target = join(work, label);
  mkdirSync(target);
  execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar',
    ['-xf', path, '-C', target, resources + '/'], { windowsHide: true });
  const dir = join(target, resources, 'app');
  const loadModule = file => import(pathToFileURL(join(dir, file + '.mjs')).href);
  const { readSeed, unpack } = await loadModule('knowledge/store');
  const pack = readSeed();
  pack.market = unpack(readFileSync(join(dir, 'trends.gz')));
  const { Session, defaults } = await loadModule('session');
  const { context } = await loadModule('agent/policy');
  const { commitValidated } = await loadModule('agent/commit');
  const { Controller } = await loadModule('agent/controller');
  const { Audit, providers } = await loadModule('agent/gateway');
  const { panel } = await loadModule('agent/panel');
  const execute = engine === 'legacy' ? (await loadModule('agent/runtime')).run
    : (await loadModule('agent/auto-graph')).runAutoGraph;
  return { label, engine, sha256, dir, pack, Session, defaults, context, commitValidated, execute, Controller, Audit, providers, panel };
}

export async function loadBuilds({ optimized = false, quality = false, migration = false } = {}) {
  mkdirSync(join(base, '.work'), { recursive: true });
  const work = mkdtempSync(join(base, '.work', 'paired-'));
  process.once('exit', () => {
    try { rmSync(work, { recursive: true, force: true, maxRetries: 2 }); } catch { /* locked worker files */ }
  });
  const [before, after] = quality ? ['beforeQuality','optimized'] : optimized ? ['graph','optimized'] : ['legacy','graph'];
  const a = await load(before, work, false, migration);
  const b = await load(after, work, quality, migration);
  if (a.pack.lib.knowledgeId !== b.pack.lib.knowledgeId ||
      JSON.stringify(a.pack.market) !== JSON.stringify(b.pack.market)) throw Error('CATALOG_MISMATCH');
  return { [before]: a, [after]: b };
}
