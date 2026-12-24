import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// Exercise the desktop adapter using real payloads from the React editor.
// The test has no HTTP endpoint. Only this test process exchanges requests with Chrome.
export async function checkLocalDesign({evaluate, click, capture, binary}) {
  const outfile = resolve('.smoke', 'sidecar-adapter.cjs');
  await build({
    stdin: { resolveDir:process.cwd(), contents: [
      "export {EngineSidecarScheduler} from './apps/desktop/electron/engine-sidecar/scheduler.ts'",
      "export {normalizeSidecarGeneratePayload} from './apps/desktop/electron/engine-sidecar/input.ts'",
      "export {buildDigitizeResponse} from './apps/desktop/electron/engine-sidecar/product.ts'",
    ].join(';') },
    alias:{'@aemb/core':resolve('packages/core/src/index.ts')}, bundle:true, platform:'node', format:'cjs', outfile,
  });
  const {EngineSidecarScheduler,normalizeSidecarGeneratePayload,buildDigitizeResponse} =
    (await import(pathToFileURL(outfile).href)).default;
  const engine = new EngineSidecarScheduler({ launch:{command:binary} });
  const runs = [];
  const pumpUntil = async expression => {
    const until = Date.now() + 20000;
    while (Date.now() < until) {
      const request = await evaluate('window.nextEngineRequest?.payload');
      if (request) {
        const input = normalizeSidecarGeneratePayload(request);
        const {plan,run} = await engine.generate(input);
        runs.push({engine:plan.engine.id, records:plan.stitches.length});
        const response = buildDigitizeResponse(request,input,plan,run);
        await evaluate('window.nextEngineRequest.done(' + JSON.stringify(response) + ');window.nextEngineRequest = null;true');
      }
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve,120));
    }
    throw Error('Rust flow timeout ' + expression + ' ' + await evaluate('document.body.innerText.slice(-450)'));
  };
  try {
    await evaluate(`(() => {
      const host = window.aemb.engine;
      const quality = host.quality;
      host.digitize = payload => new Promise(done => { window.nextEngineRequest = { payload, done }; });
      host.quality = async input => {
        if (input.checkDeterminism && !input.determinismRerun) {
          const result = await host.digitize({design:input.design,embroidery:input.embroidery});
          input.determinismRerun = {stitches:result.stitches, fingerprint:result.run.fingerprint, engine:input.engine};
        }
        return quality(input);
      };
      window.originalClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function() {
        if (!this.download.toLowerCase().endsWith('.dst')) return window.originalClick.call(this);
      };
    })()`);
    await click('home-local-example');
    await pumpUntil("!!document.querySelector('[data-testid=sample-surface]')");
    await capture('23-rust-trial');
    await click('import-primary-action');
    await pumpUntil("document.querySelector('[data-testid=workflow-quality]')?.disabled === false");
    await evaluate("document.querySelector('.toast-close')?.click();true");
    await new Promise(resolve => setTimeout(resolve,300));
    await capture('24-rust-editor');
    await click('open-export-modal');
    await pumpUntil("document.querySelector('[data-testid=export-dst-button]')?.disabled === false");
    await click('export-dst-button');
    await pumpUntil("!!document.querySelector('.export-result-card.is-ok')");
    await capture('25-rust-export');
    if (runs.length < 2 || runs[0].records !== runs[1].records) throw Error('Trial and adopted stitch counts differ');
    return JSON.stringify(runs);
  } finally {
    engine.disposeNow();
  }
}
