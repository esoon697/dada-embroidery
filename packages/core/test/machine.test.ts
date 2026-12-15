import { describe, expect, it } from 'vitest';
import {
  buildMachinePlan,
  createMachineState,
  machineCursorAt,
  machineMarkStale,
  machinePause,
  machineRethread,
  machineStart,
  machineStop,
  machineTick,
  machineTriggerThreadBreak,
  type ColorBlock,
  type Stitch,
} from '../src/index.js';

const blocks: ColorBlock[] = [
  { index: 0, threadColorId: 'th_red', startStitch: 0, endStitch: 2, stitchCount: 2 },
  { index: 1, threadColorId: 'th_blue', startStitch: 3, endStitch: 5, stitchCount: 2 },
];

const stitches: Stitch[] = [
  { x: 0, y: 0, kind: 'normal', sourceObjectId: 'obj_a' },
  { x: 2, y: 0, kind: 'normal', sourceObjectId: 'obj_a' },
  { x: 2, y: 0, kind: 'trim', sourceObjectId: 'obj_a' },
  { x: 2, y: 0, kind: 'color-change', sourceObjectId: 'obj_b' },
  { x: 10, y: 0, kind: 'normal', sourceObjectId: 'obj_b' },
  { x: 12, y: 0, kind: 'normal', sourceObjectId: 'obj_b' },
  { x: 12, y: 0, kind: 'stop', sourceObjectId: 'obj_b' },
  { x: 12, y: 0, kind: 'end', sourceObjectId: 'obj_b' },
];

describe('machine simulator', () => {
  it('builds a plan with machine rhythm durations and cumulative cursor lookup', () => {
    const plan = buildMachinePlan(stitches, blocks);
    expect(plan.totalMs).toBeGreaterThan(0);
    expect(plan.durationsMs[2]).toBe(400); // trim
    expect(plan.durationsMs[3]).toBe(3000); // color change
    expect(plan.durationsMs[6]).toBe(2000); // stop
    expect(plan.durationsMs[7]).toBe(0); // end
    expect(machineCursorAt(plan, 0)).toBe(0);
    expect(machineCursorAt(plan, plan.cumulativeMs[2]! + 1)).toBe(2);
    expect(machineCursorAt(plan, plan.totalMs)).toBe(stitches.length);
  });

  it('executes stitches in order and logs object, trim, thread change, stop and completion', () => {
    const plan = buildMachinePlan(stitches, blocks);
    let state = machineStart(plan, createMachineState(1));
    expect(state.status).toBe('running');
    expect(state.currentThreadId).toBe('th_red');
    // Advance enough real time at 1x to finish, in a few slices.
    state = machineTick(plan, state, 1000);
    state = machineTick(plan, state, 1000);
    state = machineTick(plan, state, 2000);
    state = machineTick(plan, state, 10000);
    expect(state.status).toBe('completed');
    expect(state.cursor).toBe(stitches.length);
    const kinds = state.log.map((entry) => entry.kind);
    expect(kinds).toContain('start');
    expect(kinds).toContain('object-start');
    expect(kinds).toContain('trim');
    expect(kinds).toContain('thread-change');
    expect(kinds).toContain('stop');
    expect(kinds).toContain('complete');
    expect(state.currentThreadId).toBe('th_blue');
  });

  it('pauses, resumes, stops and resets without losing its simulated cursor', () => {
    const plan = buildMachinePlan(stitches, blocks);
    let state = machineStart(plan, createMachineState(4));
    state = machineTick(plan, state, 50);
    const cursorBeforePause = state.cursor;
    state = machinePause(state);
    expect(state.status).toBe('paused');
    const simulatedBefore = state.simulatedMs;
    state = machineTick(plan, state, 10000);
    expect(state.simulatedMs).toBe(simulatedBefore); // paused does not advance
    state = machineStart(plan, state);
    expect(state.status).toBe('running');
    expect(state.cursor).toBe(cursorBeforePause);
    state = machineTick(plan, state, 10000);
    expect(state.status).toBe('completed');
    state = machineStart(plan, state); // restart completed run
    expect(state.status).toBe('running');
    expect(state.cursor).toBe(0);
    state = machineTick(plan, state, 10);
    state = machineStop(state);
    expect(state.status).toBe('idle');
    expect(state.cursor).toBe(0);
    expect(state.simulatedMs).toBe(0);
    expect(state.log.some((entry) => entry.kind === 'reset')).toBe(true);
  });

  it('handles thread-break and stale-plan alarms, rethread and recovery', () => {
    const plan = buildMachinePlan(stitches, blocks);
    let state = machineStart(plan, createMachineState(1));
    state = machineTick(plan, state, 300);
    state = machineTriggerThreadBreak(plan, state);
    expect(state.status).toBe('error');
    expect(state.alarm?.type).toBe('thread-break');
    const frozen = state.simulatedMs;
    state = machineTick(plan, state, 10000);
    expect(state.simulatedMs).toBe(frozen);
    state = machineRethread(state, false);
    expect(state.status).toBe('paused');
    expect(state.alarm).toBeNull();
    expect(state.log.some((entry) => entry.kind === 'rethread')).toBe(true);
    state = machineStart(plan, state);
    expect(state.status).toBe('running');
    // A stale plan pauses the running job with an alarm.
    state = machineMarkStale(plan, state);
    expect(state.status).toBe('error');
    expect(state.alarm?.type).toBe('plan-stale');
    // Plan-stale is not cleared by a thread rethread action.
    state = machineRethread(state, true);
    expect(state.status).toBe('error');
    expect(state.alarm?.type).toBe('plan-stale');
  });
});
