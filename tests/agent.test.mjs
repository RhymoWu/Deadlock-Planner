import test from 'node:test';
import {fixtures,scenario} from './agent/phase1.mjs';
for(const [code,q] of fixtures)test(code+' '+q,()=>scenario(code,q));
