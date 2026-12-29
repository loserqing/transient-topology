// Coordinates from the historical official emoji component, not approximated
// Unicode replacements. Asset provenance is in public/emoji/NOTICE.txt.
export const CHAT_EMOJI_SPRITE=Object.freeze({path:'/emoji/wechat-sprite.png',width:724,height:658,cell:64});
export const CHAT_EMOJI=Object.freeze({
  '[微笑]':Object.freeze({x:132,y:132,style:'smiley_0'}),
  '[捂脸]':Object.freeze({x:0,y:66,style:'e2_05'}),
  '[机智]':Object.freeze({x:66,y:66,style:'e2_06'}),
  '[OK]':Object.freeze({x:66,y:594,style:'smiley_89'}),
  '[汗]':Object.freeze({x:264,y:330,style:'smiley_315'}),
  '[偷笑]':Object.freeze({x:0,y:264,style:'smiley_20'}),
});
const tokenPattern=/\[(?:微笑|捂脸|裂开|机智|OK|汗|偷笑)\]/g;
const unicodePattern=/🙂|🤦(?:\u200D[♀♂]\uFE0F?)?|🫠|🤓|👌(?:[🏻🏼🏽🏾🏿])?|😅|🤭/gu;
export function chatEmojiParts(value){
  const source=String(value??''),parts=[];let from=0;
  for(const match of source.matchAll(tokenPattern)){
    if(!CHAT_EMOJI[match[0]])continue;
    if(match.index>from)parts.push({text:source.slice(from,match.index)});
    parts.push({text:match[0],token:match[0]});from=match.index+match[0].length;
  }
  if(from<source.length)parts.push({text:source.slice(from)});
  return parts;
}
export function chatEmojiPosition(token){
  const entry=CHAT_EMOJI[token];if(!entry)return null;
  return `${entry.x/(CHAT_EMOJI_SPRITE.width-CHAT_EMOJI_SPRITE.cell)*100}% ${entry.y/(CHAT_EMOJI_SPRITE.height-CHAT_EMOJI_SPRITE.cell)*100}%`;
}
export const chatEmojiCount=value=>[...String(value??'').matchAll(tokenPattern)].length
  +[...String(value??'').matchAll(unicodePattern)].length;
export const withoutChatEmoji=value=>String(value??'').replace(tokenPattern,'').replace(unicodePattern,'');
