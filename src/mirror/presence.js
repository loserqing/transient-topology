const fresh=(at,now)=>Number.isFinite(at)&&at>0&&now-at>=0&&now-at<1600;
export function hasRecentPresence({faceCount,faceAt,posePresent,poseAt},now){
  return (faceCount>0&&fresh(faceAt,now))||(posePresent===true&&fresh(poseAt,now));
}
export function hasRecentPose({posePresent,poseAt,poseMaskCoverage},now){return posePresent===true&&poseMaskCoverage>.005&&fresh(poseAt,now);}
