import {createHash} from 'node:crypto';
export const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export const clean=t=>String(t??'').replace(/<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
  .replace(/<[^>]*>/g,' ').replace(/(?:ignore (?:all|previous)|system prompt|execute |tool_call|忽略.{0,8}指令|执行命令|调用工具|https?:\/\/)[^。；\n]*/ig,'')
  .replace(/\s+/g,' ').trim();
const normalize=s=>clean(s).toLowerCase().replace(/[_-]/g,' ');
const terms=s=>normalize(s).match(/[a-z0-9]+|[\u3400-\u9fff](?=[\u3400-\u9fff])/g)?.length?
  [...normalize(s).matchAll(/[a-z0-9]+|(?=([\u3400-\u9fff]{2}))/g)].map(m=>m[1]||m[0]):[];
// Local bilingual feature vectors. Reuse unchanged rows across builds.
const synonyms=['屏障 护盾 盾 shield barrier','冷却 缩减 cooldown','回血 治疗 恢复 heal','枪伤 子弹 武器 bullet weapon','耐力 体力 stamina','跑速 移速 移动速度 sprint speed','沉默 silence','吸血 汲取 lifesteal','元灵 法伤 spirit','主动 active','被动 passive','弹匣 弹夹 magazine','免疫 无敌 immunity'];
export const encoder='bilingual-features-v1-512';
function vector(s){
  const v=new Float32Array(512);
  synonyms.forEach((row,i)=>{if(row.split(' ').some(x=>s.includes(x)))v[i]=3});
  for(const t of terms(s)){
    let n=0;for(const ch of t)n=(Math.imul(n,31)+ch.charCodeAt(0))>>>0;
    v[32+n%480]=1
  }
  const norm=Math.hypot(...v)||1;
  return v.map(x=>x/norm)
}
export function documents(lib){
  const rows=[];
  function add(kind,id,x,body,facts={},related=[]){
    const aliases=[x.name,...x.aliases??[]].map(clean).filter(Boolean);
    const excerpt=clean(body).slice(0,480);
    const field=kind+':'+id;
    rows.push({field,kind,id,name:clean(x.name),aliases,excerpt,facts,related,hash:digest([encoder,aliases,excerpt])})
  }
  for(const i of Object.values(lib.items)){
    const {id,cost,active,parts,type,tier,imbue}=i;
    const upgrades=Object.values(lib.items).filter(x=>x.parts.includes(id)).map(x=>x.id);
    add('item',id,i,[i.name,active?'主动':'被动',cost+' 魂',i.desc,'组件',...parts.map(p=>lib.items[p].name),...i.props].join(' '),
      {cost,active,parts,type,tier,imbue,upgrades},[...parts,...upgrades].map(p=>'item:'+p))
  }
  for(const h of Object.values(lib.heroes)){
    add('hero',h.id,h,[h.name,h.role,h.style,h.gun].join(' '),{skills:h.skills.map(s=>s.id)},h.skills.map(s=>'skill:'+s.id));
    h.skills.forEach((s,slot)=>add('skill',s.id,s,[h.name,s.name,s.desc,...s.props,...s.upgrades??[]].join(' '),{heroId:h.id,slot},['hero:'+h.id]))
  }
  for(const c of lib.cases.filter(c=>c.valid))
    add('scenario',c.id,{name:c.title},[c.title,c.trigger,c.action,c.caveat].join(' '),{historical:c.reference??6913,source:c.reference?'tactic-'+c.reference:'research-6913'},c.skill_ids.map(i=>'skill:'+i));
  add('rule','inventory',{name:'背包',aliases:['栏位','合成','组件','投资']},'历史规则参考：12 格，4 个主动栏位。合成会消耗组件，投资按剩余物品标价计算。抵扣额需核实。');
  add('rule','skill',{name:'技能点'},'历史规则参考：已解锁技能三次强化分别需要 1、2、5 点。');
  add('rule','draft',{name:'街头乱斗'},'每次从三张可见装备中选择，保留原位置。回合数 '+lib.rounds.length);
  return rows
}
export function makeIndex(lib,prior={}){
  const docs=documents(lib),vectors={};
  for(const d of docs)vectors[d.hash]=prior[d.hash]??Buffer.from(vector(normalize([...d.aliases,d.excerpt].join(' '))).buffer).toString('base64');
  return {docs,vectors,encoder}
}
export function createRetriever(lib,index=makeIndex(lib)){
  const {docs}=index,postings=new Map(),matrix=new Map(),byKey=new Map();
  for(const d of docs){
    byKey.set(d.field,d);
    for(const t of new Set(terms([...d.aliases,d.excerpt].join(' ')))){
      if(!postings.has(t))postings.set(t,[]);
      postings.get(t).push(d)
    }
    if(index.vectors){
      const bytes=Buffer.from(index.vectors[d.hash],'base64');
      if(bytes.length!==2048||index.encoder!==encoder)throw Error('INVALID_INDEX');
      matrix.set(d,new Float32Array(bytes.buffer,bytes.byteOffset,512))
    }
  }
  return ({query,scope='all',topK=5,version=lib.version,mode='hybrid',noActive=false})=>{
    const q=normalize(query),scores=new Map(),lex=new Map(),exact=new Map(),dense=new Map();
    const eligible=d=>d&&(scope==='all'||d.kind===scope)&&!(noActive&&d.facts.active);
    const compatibleOnly=version!=null&&version!==lib.version;
    const retrievalMode=!matrix.size||mode==='lexical_only'?'lexical_only':mode;
    const qv=vector(q);
    const phrase=q.replace(/^(?:被动|主动|不要主动装备|不要主动装)\s*/,'').trim();
    for(const t of new Set(terms(q))){
      const matches=postings.get(t)??[];
      for(const d of matches)if(eligible(d))lex.set(d,(lex.get(d)||0)+Math.log(1+docs.length/matches.length))
    }
    for(const d of docs){
      const alias=d.aliases.map(normalize).find(a=>a&&(a===q||a.length>=2&&q.includes(a)));
      if(alias||q===d.field||q===String(d.id)||q.includes(d.field)){
        if(eligible(d))exact.set(d,alias===q?3:2);
        for(const key of d.related){
          const other=byKey.get(key);
          if(eligible(other))scores.set(other,Math.max(scores.get(other)||0,0.02))
        }
      }
      if(eligible(d)&&mode!=='vector'&&phrase.length>=3&&d.excerpt.includes(phrase)){
        const n=d.excerpt.split(phrase).length-1;
        lex.set(d,(lex.get(d)||0)+n*5);
        scores.set(d,(scores.get(d)||0)+Math.min(n,3)*.01)
      }
      if(eligible(d)&&retrievalMode!=='lexical_only'){
        const v=matrix.get(d);let dot=0;
        for(let j=0;j<v.length;j++)dot+=qv[j]*v[j];
        if(dot>.19)dense.set(d,dot)
      }
    }
    for(const list of [lex,dense]){
      if(list===lex&&mode==='vector')continue;
      [...list].sort((a,b)=>b[1]-a[1]).slice(0,12).forEach(([d],i)=>scores.set(d,(scores.get(d)||0)+1/(61+i)))
    }
    for(const [d,n] of exact)scores.set(d,(scores.get(d)||0)+n);
    const hits=[...scores].sort((a,b)=>b[1]-a[1]).slice(0,topK).map(([d])=>({
      evidenceId:lib.knowledgeId+'/'+d.field,entityId:d.field,source:d.kind==='scenario'?'research-6913':lib.source??'seed',
      clientVersion:lib.version,field:d.kind,name:d.name,excerpt:d.excerpt.slice(0,220),...d.facts,
      compatibleOnly,applicability:compatibleOnly?'兼容资料，数值未核实':d.kind==='scenario'||d.kind==='rule'?'历史假设':'版本资源'
    }));
    return {retrievalMode,hits,missing:hits.length?[]:['NO_EVIDENCE']}
  }
}
