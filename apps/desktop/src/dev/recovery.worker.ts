import { bytesToBase64, encodeProject, type ProjectSnapshot } from '@aemb/core';

self.onmessage = ({ data }: MessageEvent<ProjectSnapshot>) => {
  self.postMessage(bytesToBase64(encodeProject(data)));
};
