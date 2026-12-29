import {main} from '../m0/collector/collector.mjs';
main(JSON.parse(process.env.PLANNER_ARGS)).catch(()=>process.exit(1));
