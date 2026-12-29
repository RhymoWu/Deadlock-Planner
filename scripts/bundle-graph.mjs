import fs from 'node:fs';
import path from 'node:path';
import {build} from 'esbuild';

// These npm tarballs omit the MIT text included in their upstream repositories.
const mitHolders={
  '@cfworker/json-schema':'2020 Jeremy Danyow', // https://github.com/cfworker/cfworker/blob/master/LICENSE.md
  'js-tiktoken':'2022 OpenAI, Shantanu Jain' // https://github.com/dqbd/tiktoken/blob/main/LICENSE
};

// Ship an ESM graph with its SDK dependencies. The application modules stay in
// their original locations so relative URLs to knowledge and collector files work.
export async function bundleGraph(dest,folder){
  const entries=['graph','auto-graph'].map(name=>path.resolve('app/agent/'+name+'.mjs'));
  const {metafile}=await build({
    entryPoints:entries,outdir:dest+'/app/agent',outExtension:{'.js':'.mjs'},
    bundle:true,format:'esm',platform:'node',target:'node22',metafile:true,
    external:['electron','node:*'],legalComments:'eof',
    banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"},
    plugins:[{name:'local-modules',setup(b){
      // LangSmith probes the optional ws module even with tracing disabled.
      // Bind the native implementation instead of resolving outside the archive.
      b.onResolve({filter:/^ws$/},()=>({path:'native-websocket',namespace:'native'}));
      b.onLoad({filter:/^native-websocket$/,namespace:'native'},()=>({contents:'export default globalThis.WebSocket'}));
      b.onResolve({filter:/^\./},args=>{
        if(entries.includes(args.importer)&&args.path!=='../../offline.mjs')return {path:args.path,external:true}
      })
    }}]
  });
  for(const entry of entries){
    const file=path.resolve(dest,'app/agent',path.basename(entry));
    if(!Object.keys(metafile.outputs).some(out=>path.resolve(out)===file))throw Error('Missing ESM entry '+file)
  }
  const files=Object.values(metafile.outputs).flatMap(out=>Object.keys(out.inputs).filter(f=>out.inputs[f].bytesInOutput>0));
  if(!files.includes('offline.mjs')||!files.some(f=>f.includes('@langchain/langgraph/')))throw Error('Missing graph dependencies');
  for(const out of Object.values(metafile.outputs)){
    for(const spec of out.imports)if(spec.external&&!spec.path.startsWith('node:')&&!spec.path.startsWith('.'))
      throw Error('Unexpected runtime import '+spec.path)
  }
  const packages=new Set();
  for(const file of files){
    const match=file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if(match)packages.add(match[1])
  }
  const notices=[];
  for(const dir of [...packages].sort()){
    const pkg=JSON.parse(fs.readFileSync(dir+'/package.json','utf8'));
    const license=fs.readdirSync(dir).find(f=>/^licen[cs]e(?:\.(md|txt))?$/i.test(f));
    if(!license&&(!mitHolders[pkg.name]||pkg.license!=='MIT'))throw Error('Missing license for '+dir);
    const terms=license?fs.readFileSync(dir+'/'+license,'utf8'):
      fs.readFileSync('node_modules/@langchain/core/LICENSE','utf8').replace('LangChain, Inc.',mitHolders[pkg.name]);
    notices.push(pkg.name+' '+pkg.version+' ('+pkg.license+')\n'+terms)
  }
  fs.writeFileSync(folder+'/THIRD-PARTY.txt',notices.join('\n\n----------------\n\n'));
  console.log('Bundled graph with',packages.size,'packages')
}
