import {workerData,parentPort} from 'node:worker_threads';
import {Store} from './store.mjs';
import {sync} from './updates.mjs';
const store=new Store(workerData.dir);
try{await sync(store,workerData.target,{force:workerData.force,progress:j=>parentPort.postMessage(j.status)})}
finally{store.db.close()}
