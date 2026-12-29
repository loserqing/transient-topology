// Developer build only. The exhibition machine needs the packaged executable.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import assert from 'node:assert/strict';

assert.equal(process.platform+'-'+process.arch,'darwin-arm64');
const truss=process.env.TRUSS||'truss';
const root=fileURLToPath(new URL('../native/quota/',import.meta.url));
const temp=mkdtempSync(join(root,'.build-'));
const bin='quota-darwin-arm64';
const hash=file=>createHash('sha256').update(readFileSync(join(temp,file))).digest('hex');
try {
  for(const file of ['package.truss','package.lock','main.truss'])copyFileSync(join(root,file),join(temp,file));
  for(const tool of [truss,truss+'-bootstrap'])execFileSync(tool,['check','--locked',temp],{stdio:'inherit'});
  for(const fn of ['eligible','decide'])execFileSync(truss,['verify-core',temp,'--function',fn,'--no-probe-rules'],{stdio:'inherit'});
  const path=join(temp,bin);
  execFileSync(truss,['build','--locked','--offline',temp,'-o',path],{stdio:'inherit'});
  for(const [bytes,expected] of [[[4,0,0,0,1],'0'],[[5,0,0,0,1],'1'],[[18,3,1,0,1],'1'],[[18,3,0,0,1],'0']]){
    assert.equal(execFileSync(path,[],{input:Buffer.from(bytes),encoding:'utf8',timeout:2000}),expected);
  }
  const manifest={compiler:execFileSync(truss,['--version'],{encoding:'utf8'}).trim(),
    source:hash('main.truss'),executable:hash(bin)};
  writeFileSync(join(temp,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  for(const file of [bin,'manifest.json'])renameSync(join(temp,file),join(root,file));
  console.log('Built',bin,manifest);
} finally {rmSync(temp,{recursive:true,force:true});}
