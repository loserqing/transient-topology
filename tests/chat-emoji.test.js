import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {CHAT_EMOJI,CHAT_EMOJI_SPRITE,chatEmojiParts,chatEmojiPosition,chatEmojiCount,withoutChatEmoji} from '../shared/chat-emoji.js';
import {EMOJI_INTERVAL,dialoguePlan,dialoguePrompt,localDialogue,assessChat,isQuestion,similarChat} from '../server/dialogue.js';

test('本地表情只解析允许的聊天 token，普通括号、代码和不可信文字保留原文',()=>{
  const parts=chatEmojiParts('这版先别全开。[捂脸] <img src=x onerror=alert(1)> [未知] [0,1]');
  assert.deepEqual(parts,[{text:'这版先别全开。'},{text:'[捂脸]',token:'[捂脸]'},{text:' <img src=x onerror=alert(1)> [未知] [0,1]'}]);
  assert.deepEqual(chatEmojiParts('普通文字'),[{text:'普通文字'}]);
  assert.deepEqual(chatEmojiParts(undefined),[]);
  assert.equal(chatEmojiCount('[OK]🙂'),2);
  assert.equal(withoutChatEmoji('先比同一版。[汗]😅'),'先比同一版。');
  assert.deepEqual(chatEmojiParts('下一版再说。[裂开]'),[{text:'下一版再说。[裂开]'}]);
  assert.equal(chatEmojiPosition('[裂开]'),null,'缺失表情不得假配另一张图');
});

const spriteFile=new URL('../public/emoji/wechat-sprite.png',import.meta.url);
test('微信 sprite 保持官方原图',{skip:existsSync(spriteFile)?false:'Local exhibition sprite is not distributed'},()=>{
  const png=readFileSync(spriteFile);
  assert.equal(createHash('sha256').update(png).digest('hex'),'a79df3f4f8cc58ad11a3b93ebdc8d08b053fa6efd1e511552a215c493cea6594');
  assert.equal(png.readUInt32BE(16),CHAT_EMOJI_SPRITE.width);
  assert.equal(png.readUInt32BE(20),CHAT_EMOJI_SPRITE.height);
});

test('六种表情坐标来自同版组件且位于图片范围内',()=>{
  assert.deepEqual(CHAT_EMOJI,{
    '[微笑]':{x:132,y:132,style:'smiley_0'},'[捂脸]':{x:0,y:66,style:'e2_05'},
    '[机智]':{x:66,y:66,style:'e2_06'},'[OK]':{x:66,y:594,style:'smiley_89'},
    '[汗]':{x:264,y:330,style:'smiley_315'},'[偷笑]':{x:0,y:264,style:'smiley_20'},
  });
  for(const [token,{x,y}]of Object.entries(CHAT_EMOJI)){
    assert.ok(x>=0&&y>=0&&x+64<=CHAT_EMOJI_SPRITE.width&&y+64<=CHAT_EMOJI_SPRITE.height);
    assert.ok(chatEmojiParts(token).some(part=>part.token===token));
    assert.ok(chatEmojiPosition(token).split(' ').every(value=>Number.isFinite(parseFloat(value))));
  }
  for(let exchange=0;exchange<72;exchange++){
    const {emoji}=dialoguePlan(exchange,{world:{items:[]}});
    assert.ok(CHAT_EMOJI[emoji.token],'编排使用的每一种 token 均有已核定的原图');
  }
});

test('表情不能掩盖重复内容、反问或变成密集贴图',()=>{
  assert.equal(similarChat('默认配置先别塞满。[捂脸]','默认配置先别塞满。[偷笑]'),true);
  assert.equal(isQuestion('再改一次吗？[微笑]'),true);
  assert.equal(isQuestion('再改一次吗[微笑]'),true);
  assert.equal(assessChat('先固定这组参数。[捂脸][汗]'),'emoji-density');
  assert.equal(assessChat('先固定这组参数。🤦😅'),'emoji-density');
  assert.equal(assessChat('先固定这组参数。[汗]',{history:['先比较连接。[OK]','先留基础版。']}),'emoji-quota');
  assert.equal(assessChat('先固定这组参数。[汗]',{history:['先比较连接。[OK]','先留基础版。','端点另算。','下一版再看。']}),null);
});

test('长期本地闲聊每四句最多一枚，席位轮换到总设计师且不强制模型使用',()=>{
  const history=[],emojiPositions=[],roles=new Set();
  for(let exchange=0;exchange<72;exchange++){
    const plan=dialoguePlan(exchange,{running:true,world:{items:[]}});
    for(let turn=0;turn<3;turn++){
      const line=localDialogue(plan,turn,history,exchange);
      assert.equal(assessChat(line,{history:history.slice(-3),emoji:plan.emoji,turn}),null);
      assert.ok(chatEmojiCount(line)<=1);
      if(chatEmojiCount(line)){emojiPositions.push(history.length);roles.add(plan.roles[turn]);}
      history.push(line);
    }
  }
  assert.equal(emojiPositions.length,history.length/EMOJI_INTERVAL);
  for(let i=1;i<emojiPositions.length;i++)assert.equal(emojiPositions[i]-emojiPositions[i-1],EMOJI_INTERVAL);
  assert.ok(roles.has('director'));
  assert.ok(roles.size>=4);
  const plan=dialoguePlan(0,{world:{items:[]}});
  const permitted=dialoguePrompt(plan,1,[],[]),plain=dialoguePrompt(plan,0,[],[]);
  assert.match(permitted,/可在句末用一个\[捂脸\].*也可不用/);
  assert.match(plain,/本句不用表情/);
  assert.equal(assessChat('先固定这组参数。',{emoji:plan.emoji,turn:1}),null,'不缺表情就不触发回退');
  assert.equal(assessChat('先固定这组参数。[捂脸]',{emoji:plan.emoji,turn:0}),'emoji-turn');
});
