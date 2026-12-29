import fs from 'node:fs';
const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
export const version=pkg.displayVersion;
export const folder='Deadlock Planner '+version;
export const dir=process.argv.includes('--pack')&&process.env.PLANNER_TEST_DIST||'release/'+folder;
export const executable=dir+'/Deadlock Planner.exe';
