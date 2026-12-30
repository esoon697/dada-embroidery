import { simulateThread, type ProjectSnapshot, type ThreadView } from '@aemb/core';

self.onmessage = ({ data }:MessageEvent<{ project:ProjectSnapshot; view:ThreadView }>) => {
  try {
    let result;
    try {
      result=simulateThread(data.project,data.view);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      result=simulateThread(data.project,{...data.view,resolution:720});
    }
    self.postMessage(result,{transfer:[result.pixels.buffer as ArrayBuffer]});
  } catch {
    self.postMessage({error:'该设计超出仿真预算，请使用针迹预览或降低密度。'});
  }
};
