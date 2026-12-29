import {mkdir,readFile,writeFile,rename,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {resolveCompilerVersion} from '../src/generation/index.js';

// Read boundaries preserve the compiler used by unversioned historical files.
// Fresh artifacts are explicitly versioned by compileProgram/Coordinator.
export function restoreArtifactVersion(value){
  if(!value)return value;
  return {...value,compilerVersion:resolveCompilerVersion(value.facialFeatures,(value.compilerVersion===undefined?(value.facialFeatures?2:1):value.compilerVersion))};
}

export class Store{
  constructor(directory){this.directory=directory;this.queue=Promise.resolve();this.pending=null;this.writing=false;}
  async load(){await mkdir(join(this.directory,'artifacts'),{recursive:true});try{return JSON.parse(await readFile(join(this.directory,'state.json'),'utf8'));}catch(error){if(error.code==='ENOENT')return {};throw new Error(`无法读取保存状态：${error.message}`);}}
  save(value){
    const text=JSON.stringify(value);
    // A delayed disk must not retain every intermediate canvas snapshot. All
    // callers in the waiting batch share one receipt for its newest state.
    if(this.pending){this.pending.text=text;return this.pending.promise;}
    const pending={text};pending.promise=new Promise((resolve,reject)=>{pending.resolve=resolve;pending.reject=reject;});
    this.pending=pending;if(!this.writing)this.queue=this.flush();return pending.promise;
  }
  async flush(){
    this.writing=true;
    try{while(this.pending){const pending=this.pending;this.pending=null;try{await this.writeState(pending.text);pending.resolve();}catch(error){pending.reject(error);}}}
    finally{this.writing=false;}
  }
  async writeState(text){const target=join(this.directory,'state.json');await writeFile(target+'.tmp',text);await rename(target+'.tmp',target);}
  async checkpoint(value){const directory=join(this.directory,'checkpoints');await mkdir(directory,{recursive:true});await writeFile(join(directory,`${Date.now()}.json`),JSON.stringify(value,null,2));}
  async artifact(value){
    const name=value.id;if(!/^work-\d{6,12}$/.test(name))throw Error('作品编号无效');
    const compilerVersion=resolveCompilerVersion(value.facialFeatures,value.compilerVersion);
    const runtimeFiles=['src/generation/work.js','src/generation/facial-mapping.js','src/contract.js','shared/face-mapping.js','shared/facial-features.js'];
    const runtimeSources=Object.fromEntries(await Promise.all(runtimeFiles.map(async file=>[file,await readFile(new URL(`../${file}`,import.meta.url),'utf8')])));
    const target=join(this.directory,'artifacts',name+'.json');
    await writeFile(target+'.tmp',JSON.stringify({...value,compilerVersion,runtimeSources},null,2));await rename(target+'.tmp',target);
  }
  async round(value){const directory=join(this.directory,'rounds');await mkdir(directory,{recursive:true});if(!/^round-\d{6,12}$/.test(value.id))throw Error('轮次编号无效');const target=join(directory,value.id+'.json');await writeFile(target+'.tmp',JSON.stringify(value,null,2));await rename(target+'.tmp',target);}
  async readArtifact(id){if(!/^work-\d{6,12}$/.test(id))throw Error('作品编号无效');return restoreArtifactVersion(JSON.parse(await readFile(join(this.directory,'artifacts',id+'.json'),'utf8')));}
  async listArtifacts(){const names=(await readdir(join(this.directory,'artifacts'))).filter(name=>/^work-\d+\.json$/.test(name)).sort().reverse().slice(0,100);const rows=[];for(const name of names){const a=await this.readArtifact(name.slice(0,-5));rows.push({id:a.id,createdAt:a.createdAt,title:a.title,provenance:a.provenance,version:a.version,summary:a.summary});}return rows;}
}
