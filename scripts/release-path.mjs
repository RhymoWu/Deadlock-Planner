import fs from 'node:fs';
const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
export const version=pkg.displayVersion;
export const mainBuild=process.argv.includes('--main');
export const folder='Deadlock Planner '+(mainBuild?'main':version);
export const dir=process.argv.includes('--pack')&&process.env.PLANNER_TEST_DIST||'release/'+folder;
export const executable=dir+'/Deadlock Planner.exe';
