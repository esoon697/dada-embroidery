#!/usr/bin/env node
/**
 * Test double for the Rust aemb-engine sidecar (protocol v1, NDJSON).
 * Modes: fast (default), delay, ignore-cancel, crash-once, malformed-once.
 * Only used by engineSidecar.test.ts to exercise host timeout/cancel/crash logic
 * deterministically without adding test hooks to the real Rust engine.
 */
const fs = require('node:fs');
const readline = require('node:readline');

const mode = process.argv[2] || 'fast';
const flagPath = process.argv[3] || '';
const PROTOCOL = 1;
const engine = { id: 'aemb-engine', version: '0.1.0' };
const descriptor = {
  engine,
  protocolVersions: [1],
  implementation: 'poc-empty',
  stitchTypes: [],
  events: ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'],
  parameters: [],
  supportsUnderlay: false,
  supportsPullCompensation: false,
  supportsAngle: false,
  deterministic: true,
  supportsPartial: false,
  supportsCancellation: true,
  supportsProgress: true,
  exportFormats: [],
  limits: {
    maxDesignWidthMm: 10000,
    maxDesignHeightMm: 10000,
    maxStitches: 1000000,
    maxObjects: 100000,
    maxLineBytes: 67108864,
  },
};

function send(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function emptyPlan(inputDigest) {
  return {
    schemaVersion: 1,
    engine,
    inputDigest,
    units: 'mm',
    origin: 'top-left',
    yAxis: 'down',
    stitches: [],
    colorBlocks: [],
    statistics: {
      total: 0,
      normal: 0,
      jump: 0,
      trim: 0,
      colorChanges: 0,
      stops: 0,
      colorBlocks: 0,
      normalLength: { min: 0, max: 0, average: 0 },
      travelMm: 0,
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    },
    diagnostics: [{ code: 'engine-stub-no-stitches', severity: 'warning', message: 'fake stub sidecar' }],
    partial: false,
  };
}

let active = null;

function finishFast(requestId, inputDigest) {
  send({ protocolVersion: PROTOCOL, type: 'progress', requestId, progress: 0.25, stage: 'accepted' });
  const timer = setTimeout(() => {
    send({ protocolVersion: PROTOCOL, type: 'progress', requestId, progress: 0.75, stage: 'validating' });
    send({ protocolVersion: PROTOCOL, type: 'progress', requestId, progress: 1, stage: 'complete' });
    send({ protocolVersion: PROTOCOL, type: 'result', requestId, plan: emptyPlan(inputDigest) });
  }, 15);
  active = { requestId, inputDigest, timer, cancelled: false };
}

function handle(message) {
  if (message.protocolVersion !== PROTOCOL) {
    send({
      protocolVersion: PROTOCOL,
      type: 'error',
      requestId: typeof message.requestId === 'string' ? message.requestId : null,
      error: { code: 'protocol-version-unsupported', message: 'bad version', retryable: false },
    });
    return;
  }
  if (message.type === 'ping') {
    send({ protocolVersion: PROTOCOL, type: 'pong', requestId: message.requestId, engine });
    return;
  }
  if (message.type === 'describe') {
    send({ protocolVersion: PROTOCOL, type: 'describeResult', requestId: message.requestId, descriptor });
    return;
  }
  if (message.type === 'shutdown') {
    send({ protocolVersion: PROTOCOL, type: 'shutdownAck', requestId: message.requestId });
    process.exit(0);
  }
  if (message.type === 'cancel') {
    const targetId = message.targetRequestId;
    if (active && active.requestId === targetId && !active.cancelled) {
      if (mode === 'ignore-cancel') {
        send({ protocolVersion: PROTOCOL, type: 'cancelAck', requestId: message.requestId, targetRequestId: targetId, cancelled: true });
        return;
      }
      active.cancelled = true;
      clearTimeout(active.timer);
      send({ protocolVersion: PROTOCOL, type: 'cancelAck', requestId: message.requestId, targetRequestId: targetId, cancelled: true });
      send({
        protocolVersion: PROTOCOL,
        type: 'error',
        requestId: targetId,
        error: { code: 'cancelled', message: 'cancelled by host', retryable: false },
      });
      return;
    }
    send({
      protocolVersion: PROTOCOL,
      type: 'cancelAck',
      requestId: message.requestId,
      targetRequestId: targetId,
      cancelled: false,
    });
    return;
  }
  if (message.type !== 'generate' && message.type !== 'demo') {
    send({
      protocolVersion: PROTOCOL,
      type: 'error',
      requestId: message.requestId || null,
      error: { code: 'protocol-unsupported-message', message: 'unknown message', retryable: false },
    });
    return;
  }
  const { requestId, input } = message;
  if (mode === 'crash-once' && flagPath && !fs.existsSync(flagPath)) {
    fs.writeFileSync(flagPath, 'crashed');
    process.exit(7);
  }
  if (mode === 'malformed-once' && flagPath && !fs.existsSync(flagPath)) {
    fs.writeFileSync(flagPath, 'malformed');
    process.stdout.write('this is not json\n');
    return;
  }
  if (mode === 'delay' || mode === 'ignore-cancel') {
    send({ protocolVersion: PROTOCOL, type: 'progress', requestId, progress: 0.2, stage: 'accepted' });
    const timer = setTimeout(() => {
      send({ protocolVersion: PROTOCOL, type: 'result', requestId, plan: emptyPlan(input.inputDigest) });
    }, mode === 'delay' ? 900 : 5000);
    active = { requestId, inputDigest: input.inputDigest, timer, cancelled: false };
    return;
  }
  finishFast(requestId, input.inputDigest);
}

send({ protocolVersion: PROTOCOL, type: 'ready', descriptor });
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({
      protocolVersion: PROTOCOL,
      type: 'error',
      requestId: null,
      error: { code: 'protocol-invalid', message: 'bad json', retryable: false },
    });
    return;
  }
  handle(message);
});
rl.on('close', () => process.exit(0));
