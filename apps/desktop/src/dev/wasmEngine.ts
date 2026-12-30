import {
  assertCanonicalStitchPlan, ENGINE_MAX_LINE_BYTES, validateCanonicalPlanAgainstInput,
  type EngineDescriptor, type EngineGenerateInput,
} from '@aemb/core';

type WasmApi = {
  memory: WebAssembly.Memory;
  prepare(size: number): number;
  run(): number;
  output_len(): number;
};

export function wasmEngine(instance: WebAssembly.Instance) {
  const api = instance.exports as unknown as WasmApi;
  function transaction(input?: EngineGenerateInput) {
    const bytes = input ? new TextEncoder().encode(JSON.stringify(input)) : new Uint8Array();
    if (bytes.length > ENGINE_MAX_LINE_BYTES) throw new Error('制版输入超过 64 MiB，请减少分区或降低细节。');
    const address = api.prepare(bytes.length);
    if (!address) throw new Error('无法分配制版内存。');
    new Uint8Array(api.memory.buffer, address, bytes.length).set(bytes);
    const start = api.run();
    // run may grow memory, invalidating all earlier views.
    const result = JSON.parse(new TextDecoder().decode(new Uint8Array(api.memory.buffer, start, api.output_len())));
    if (result.code) throw new Error('[' + result.code + '] ' + result.message);
    return result;
  }
  return {
    describe: (): EngineDescriptor => transaction(),
    generate(input: EngineGenerateInput) {
      const plan = assertCanonicalStitchPlan(transaction(input));
      const issue = validateCanonicalPlanAgainstInput(plan, input)[0];
      if (issue) throw new Error(issue.message);
      return plan;
    },
  };
}
