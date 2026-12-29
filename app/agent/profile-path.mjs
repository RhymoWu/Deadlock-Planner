import {existsSync} from 'node:fs';
import {join} from 'node:path';

// Only the local history and benchmark scripts read 1.x archives.
export const historyFolder='deadlock-banner';
export function existingProfile(base){
  const latest=join(base,'deadlock-planner-v3');
  if(existsSync(join(latest,'settings.json')))return latest;
  const current=join(base,'deadlock-planner-v2');
  const previous=join(base,'deadlock-banner-v2');
  return !existsSync(join(current,'settings.json'))&&existsSync(join(previous,'settings.json'))?previous:current;
}
