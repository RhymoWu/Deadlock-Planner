import {roleLabels} from './roles.mjs';
import fs from 'node:fs';
import {write} from '../../m0/collector/timeline.mjs';

export const ruleLimits={general:600,personal:300,hero:500};
export const emptyRules=()=>({schema:1,enabled:true,general:'',personal:'',heroes:{}});
function checked(data){
  const text=(x,n)=>typeof x==='string'&&x.length<=n&&!x.includes('\0');
  if(data?.schema!==1||typeof data.enabled!=='boolean'||!text(data.general,ruleLimits.general)||
    !text(data.personal,ruleLimits.personal)||!data.heroes||typeof data.heroes!=='object'||Array.isArray(data.heroes)||
    Object.keys(data.heroes).length>500||Object.keys(data).some(k=>k!=='roles'&&!Object.hasOwn(emptyRules(),k)))throw Error('INVALID_STRATEGY');
  const heroes={};
  for(const [id,rule] of Object.entries(data.heroes)){
    if(!/^[1-9]\d{0,9}$/.test(id)||!text(rule,ruleLimits.hero))throw Error('INVALID_STRATEGY');
    if(rule.trim())heroes[id]=rule.trim()
  }
  const roles={};
  if(data.roles!==undefined){
    if(!data.roles||typeof data.roles!=='object'||Array.isArray(data.roles)||Object.keys(data.roles).length>500)throw Error('INVALID_STRATEGY');
    for(const [k,r] of Object.entries(data.roles)){
      if(!/^[1-9]\d{0,9}$/.test(k)||typeof r!=='string'||!Object.hasOwn(roleLabels,r))throw Error('INVALID_STRATEGY');
      roles[k]=r
    }
  }
  return {...Object.keys(roles).length?{roles}:{},schema:1,enabled:data.enabled,general:data.general.trim(),personal:data.personal.trim(),heroes}
}
export function readStrategy(file){
  let warning='';
  for(const f of [file,file+'.bak']){
    if(!fs.existsSync(f))continue;
    try{
      const data=JSON.parse(fs.readFileSync(f,'utf8'));
      if(data?.schema>1)return {rules:emptyRules(),locked:true,warning:'策略来自更新版本，已保护原文件。请升级程序后编辑。'};
      return {rules:checked(data),warning:f===file?'':'已从备份读取策略，请核对后保存。'}
    }catch{warning='策略文件读取失败，已保护原文件。请检查用户数据目录。'}
  }
  return {rules:emptyRules(),warning,locked:!!warning}
}
export function saveStrategy(file,input){
  const rules=checked(input),old=readStrategy(file);
  if(old.locked)throw Error('PROTECTED_STRATEGY');
  write(file+'.bak',fs.existsSync(file)||fs.existsSync(file+'.bak')?old.rules:rules);
  write(file,rules);
  return {rules,warning:''}
}
export function forHero(rules,hero,sanitize){
  if(!rules?.enabled)return null;
  const fields={role:rules.roles?.[hero],general:rules.general,personal:rules.personal,hero:rules.heroes[hero]};
  const entries=Object.entries(fields).filter(([,v])=>v).map(([k,v])=>[k,sanitize(v)]);
  return entries.length?Object.fromEntries(entries):null
}
