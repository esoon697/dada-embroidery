import { planSequence, type sequenceInput } from '../application/SequenceService';

self.onmessage = (event: MessageEvent<ReturnType<typeof sequenceInput>>) => {
  self.postMessage(planSequence(event.data));
};
