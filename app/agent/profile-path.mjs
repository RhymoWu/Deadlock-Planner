import {existsSync} from 'node:fs';
import {join} from 'node:path';

// Only the local history and benchmark scripts read 1.x archives.
export const historyFolder='deadlock-banner';
export function existingProfile(base){
  const current=join(base,'deadlock-planner-v2');
  const previous=join(base,'deadlock-banner-v2');
  return !existsSync(join(current,'settings.json'))&&existsSync(join(previous,'settings.json'))?previous:current;
}
