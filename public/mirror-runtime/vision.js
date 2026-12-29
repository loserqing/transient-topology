export async function createPoseModel() {
  const vision=await import('/assets/mediapipe-tasks/vision_bundle.mjs');
  const files=await vision.FilesetResolver.forVisionTasks('/assets/mediapipe-tasks/wasm');
  // Pose supplies the real body mask. No hand model or gesture pass is loaded.
  return vision.PoseLandmarker.createFromOptions(files,{
    baseOptions:{modelAssetPath:'/assets/mediapipe-tasks/models/pose_landmarker_lite.task',delegate:'CPU'},
    runningMode:'VIDEO',numPoses:1,outputSegmentationMasks:true,
    minPoseDetectionConfidence:.55,minTrackingConfidence:.55,
  });
}
export async function createFaceModel(){
  const vision=await import('/assets/mediapipe-tasks/vision_bundle.mjs');
  const files=await vision.FilesetResolver.forVisionTasks('/assets/mediapipe-tasks/wasm');
  return vision.FaceLandmarker.createFromOptions(files,{
      baseOptions:{modelAssetPath:'/assets/mediapipe-tasks/models/face_landmarker.task',delegate:'CPU'},
      runningMode:'VIDEO',numFaces:2,minFaceDetectionConfidence:.62,minTrackingConfidence:.65,
      outputFaceBlendshapes:false,outputFacialTransformationMatrixes:false,
    });
}
