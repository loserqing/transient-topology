import {defineConfig} from 'vite';
import {resolve} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
export default defineConfig({
  define:{__HAS_CHAT_SPRITE__:JSON.stringify(existsSync(resolve('public/emoji/wechat-sprite.png')))},
  plugins:[{
  name:'mirror-shared-facial-features',
  generateBundle(){this.emitFile({type:'asset',fileName:'shared/facial-features.js',source:readFileSync(resolve('shared/facial-features.js'),'utf8')});},
}],build:{rollupOptions:{input:Object.fromEntries(['index','admin','a','b','c','study','composition','specimens','formation','c-light','light-suite'].map(name=>[name,resolve(`${name}.html`)]))}},server:{host:'127.0.0.1'}});
