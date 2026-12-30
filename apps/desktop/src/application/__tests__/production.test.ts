import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  buildProjectFiles, computeStitchMetrics, decodeProject, encodeDst, encodeProject, FABRIC_PROFILES,
  hexToRgb, PROJECT_ENTRY, rgbToLab, sewOutMetrics, validSewOut, verifyDstPath, type ProjectSnapshot, type SewOut,
} from '@aemb/core';
import { projectForStorage, projectOpenPolicy } from '../../state/controllers/projectController';
import { restoreCanvasSnapshot } from '../../state/controllers/historyController';
import { createLightweightSnapshot } from '../HistoryService';
import { buildThreadSheet, threadSheetText } from '../ThreadSheet';
import { deltaE76, measuredHex, nearestSpools, parseThreadChart, serializeThreadChart } from '../ThreadChart';
import { latestSample, repeatRuns, sewOutTarget } from '../SewOutService';
import { evaluateExportReadiness } from '../ExportPolicy';

const open = (version: number) => decodeProject(readFileSync('golden/compatibility/v' + version + '.aemb'));
const spool = { brand: 'A', code: '03', name: '红', inStock: true, hex: '#C33333' };
const measured = { ...rgbToLab(hexToRgb('#212121')), lot: '001' };
const target = (project: ProjectSnapshot) => sewOutTarget(project, buildThreadSheet(project), computeStitchMetrics(project.stitches));
const fixture = (project: ProjectSnapshot): SewOut => ({
  createdAt:'2026-01-02T03:04:05.000Z', id:'rep_fixture', target:target(project),
  actual:{machine:'TEST', material:'棉', backing:'测试衬', thread:'A 001', speed:600, seconds:120,
    breaks:1, width:45, height:20, defects:['露底'], notes:'仅测试', verdict:'rework'},
});

describe('historical project writers', () => {
  it.each([1,2,3])('opens v%i, verifies the asset and retains every machine event', version => {
    const source = open(version);
    expect(source.sourceSchemaVersion).toBe(version);
    const policy = projectOpenPolicy({...source,filePath:'original.aemb'});
    expect(policy.filePath).toBe(version < 3 ? null : 'original.aemb');
    const before = source.project;
    expect(before.stitches).toHaveLength(509);
    expect(buildThreadSheet(before).reference).toBe(version === 1 ? '5784-81E7-CBAC' : '7C8F-6FE5-C197');
    const reopened = decodeProject(encodeProject(before));
    expect(reopened.sourceSchemaVersion).toBe(3);
    expect(reopened.warnings).toEqual([]);
    const p = reopened.project;
    expect(Object.values(p.design.assets)[0]?.dataBase64).toBeTruthy();
    expect(p.design.assets).toEqual(before.design.assets);
    expect(p.stitches).toEqual(before.stitches);
    expect(p.colorBlocks).toEqual(before.colorBlocks);
    expect(p.embroidery).toEqual(before.embroidery);
    expect(p.machineDocuments).toEqual({});
    expect(evaluateExportReadiness(p).ready).toBe(false);
    expect(verifyDstPath(encodeDst(before.stitches), p.stitches)).toEqual([]);
  });

  it('detaches a checksum mismatch from the old save destination', () => {
    const files = buildProjectFiles(open(3).project);
    const path = PROJECT_ENTRY.design;
    files[path] = strToU8(new TextDecoder().decode(files[path]) + ' ');
    const opened = decodeProject(zipSync(files));
    expect(projectOpenPolicy({...opened,filePath:'original.aemb'})).toMatchObject({filePath:null,warn:true});
  });

  it.each([[1,1,100],[null,1,0],[1,'2',1]])('never fabricates landings from invalid records %#', (x,y,kind) => {
    const files = buildProjectFiles(open(3).project);
    const key = PROJECT_ENTRY.stitches;
    const raw = JSON.parse(new TextDecoder().decode(files[key]));
    raw.data[0] = [x,y,kind];
    files[key] = strToU8(JSON.stringify(raw));
    expect(() => decodeProject(zipSync(files))).toThrow(/针迹/);
  });
});

describe('measured spool batches', () => {
  it('ranks by Lab without quantizing to display RGB or losing the catalogue reference', () => {
    const m = {...spool,measured};
    const plain = {...spool, code:'01',hex:'#202020'};
    const rows = parseThreadChart(serializeThreadChart([plain,m]));
    expect(rows).toEqual([plain,m]);
    expect(nearestSpools('#212121', rows, 1)).toEqual([m]);
    expect(measuredHex(m)).toBe('#212121');
    expect(deltaE76('#212121',m)).toBe(0);
    expect(deltaE76('#212121',{...m,measured:{...measured,l:measured.l+0.001}})).toBeCloseTo(0.001,6);
  });
  it.each(['001,50,,0','001,105,1,0',',50,1,2','001,,1,2','001,5,NaN,2'])('rejects invalid or incomplete batches %s', row => {
    const header = serializeThreadChart([], true);
    expect(() => parseThreadChart(header+'\nA,03,红,#C33333,有,'+row)).toThrow('实测批号');
  });
  it('keeps the assigned measurement when inventory changes', () => {
    const p = open(3).project;
    const thread = p.embroidery.threadPalette.find(t=>t.id===p.colorBlocks[0].threadColorId)!;
    thread.assignment = {brand:spool.brand,code:spool.code,name:spool.name,hex:spool.hex,measured,designHex:thread.hex};
    const after = decodeProject(encodeProject(p)).project;
    const sheet = buildThreadSheet(after,[{...spool,measured:{...measured,lot:'002'}}]);
    expect(sheet.steps[0].stockNote).toContain('线卡已更新');
    expect(threadSheetText(sheet,'测试','')).toContain('#212121 实测批号 001');
    expect(threadSheetText(sheet,'测试','')).not.toContain('实测批号 002');
  });
});

describe('operator sew-out evidence', () => {
  it('persists separately from quality through undo, recovery and subsequent saves', () => {
    const p = open(3).project;
    const old = createLightweightSnapshot(p);
    const row = fixture(p);
    p.sewOuts = [row];
    const project = restoreCanvasSnapshot(old,p);
    for(const recovery of [false,true]) {
      const after = decodeProject(encodeProject(projectForStorage({project,artworkSources:[]},recovery))).project;
      expect(latestSample(after,target(after))).toEqual(row);
      expect(after.reports).toEqual([]);
      expect(evaluateExportReadiness(after).ready).toBe(false);
    }
  });
  it('does not re-use an outcome for a different version, machine, fabric, hoop or spool', () => {
    const p = open(3).project;
    p.sewOuts = [fixture(p)];
    for (const change of [
      (q: ProjectSnapshot) => { q.stitches[2].x += 0.1; },
      (q: ProjectSnapshot) => { q.runtime!.machineName = 'new'; },
      (q: ProjectSnapshot) => { q.runtime!.selectedHoopId = 'hoop_120x120'; },
      (q: ProjectSnapshot) => { q.embroidery.fabric = FABRIC_PROFILES[1]; },
      (q: ProjectSnapshot) => {
        const t = q.embroidery.threadPalette.find(t=>t.id===q.colorBlocks[0].threadColorId)!;
        t.assignment = {...spool, designHex:t.hex, measured};
      },
    ]) {
      const q = structuredClone(p);
      change(q);
      expect(latestSample(q,target(q))).toBeUndefined();
    }
  });
  it('computes actual throughput, time deviation at the specified speed and signed size errors', () => {
    const row = fixture(open(3).project);
    Object.assign(row.target,{normal:840,estimatedSeconds:70,width:46,height:19});
    const result = sewOutMetrics(row);
    expect(result).toMatchObject({predicted:94,throughput:420,utilization:0.7,widthError:-1,heightError:1});
    expect(result.timeError).toBeCloseTo(26/94);
    expect(result.breaksPer10k).toBeCloseTo(10000/840);
  });
  it('compares elapsed time only under matching production conditions', () => {
    const row = fixture(open(3).project);
    const changed = {...row,actual:{...row.actual,machine:'OTHER'}};
    const last = {...row,actual:{...row.actual,seconds:97,breaks:0}};
    expect(repeatRuns([row,changed],changed)).toBeUndefined();
    expect(repeatRuns([row,changed,last],last)).toEqual({count:2,accepted:0,medianSeconds:108.5,secondsDelta:-23,breaksDelta:-1});
  });
  it('rejects corrupt, unsupported and contradictory results', () => {
    const p = open(3).project;
    const row = fixture(p);
    for(const patch of [{seconds:0},{breaks:-1},{width:NaN},{defects:['unknown']},{verdict:'accept' as const}]) {
      expect(validSewOut({...row,actual:{...row.actual,...patch}})).toBe(false);
    }
    const files = buildProjectFiles(p);
    files[PROJECT_ENTRY.sewOuts] = strToU8(JSON.stringify({schemaVersion:2,rows:[row]}));
    expect(() => decodeProject(zipSync(files))).toThrow('试绣记录');
  });
});
