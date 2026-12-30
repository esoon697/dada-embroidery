// Generate editable, unsewn machine qualification coupons in a NEW directory.
// node scripts/production-kit.mjs <new-folder> [project-folder ...]
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { api, appVersion, native, wasm } from './production-api.mjs';

const [out, ...sources] = process.argv.slice(2);
assert.ok(out, 'Please specify a new output directory.');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const save = (path, data) => writeFileSync(join(out,path), data, {flag:'wx'});
const baseline = JSON.parse(readFileSync('golden/compatibility/coupons.json','utf8'));
const report = { schemaVersion: 1, createdAt: new Date().toISOString(), coupons: [], compatibility: [] };
const json = data => JSON.stringify(data, null, 2);
const rectangle = (x,y,w,h) => [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];

function coupon(fabric) {
  const name = api.FABRIC_LABELS[fabric.id].name;
  const project = api.createEmptyProject({ id:api.newId('prj'), name:name+' · 80 mm 试片', appVersion, widthMm:120, heightMm:120 });
  project.runtime.selectedHoopId = 'hoop_120x120';
  project.embroidery.fabric = {...fabric};
  const leather = fabric.id === 'fabric_leather';
  const base = leather ? 0.74 : fabric.id === 'fabric_knit' ? 0.54 : 0.46;
  const underlay = leather ? 'none' : 'edge';
  const add = (name, threadColorId, type, points, params={}) => {
    const zOrder = project.design.objects.length;
    const fillColor = project.embroidery.threadPalette.find(t=>t.id===threadColorId).hex;
    const shape = api.createPathObject({ name, sourceRef:{kind:'manual',tool:'path'}, rings:[points], fillColor, zOrder });
    const row = api.createEmbroideryObject(shape.id, threadColorId, type, zOrder, {
      underlay, continuousFill:true, densityMm:base, satinSpacingMm:base, angleDeg:0,
      maxStitchLengthMm:Math.min(4,fabric.maxStitchLengthMm),
      pullCompensationMm:fabric.defaultPullCompensationMm, ...params,
    });
    project.design.objects.push(shape);
    project.embroidery.objects.push(row);
  };
  add('尺寸框 · 80 × 80 mm','th_navy','running',rectangle(20,20,80,80),{pullCompensationMm:0,underlay:'none'});
  for(let i=0;i<3;i++) {
    const densityMm = Number((base+(i-1)*0.06).toFixed(2));
    add('行距 '+densityMm+' mm','th_navy','tatami',rectangle(26+i*24,26,20,16),{densityMm});
  }
  for(let i=0;i<3;i++) {
    const angleDeg = i*45;
    const x = 26+i*24;
    // Clipped corners keep the 45° row from ending in a tiny triangular cap.
    const corners = [[2,0],[18,0],[20,2],[20,14],[18,16],[2,16],[0,14],[0,2]];
    const zone = i===1 ? corners.map(([u,v])=>({x:x+u,y:47+v})) : rectangle(x,47,20,16);
    add('方向 '+angleDeg+'°','th_teal','tatami',zone,{angleDeg});
  }
  for(const [i,width] of [1.5,3,5].entries()) {
    add('缎柱 '+width+' mm','th_red','satin',rectangle(26,[69,76,85][i],39,width),{
      underlay:leather?'none':'center', maxStitchLengthMm:fabric.maxStitchLengthMm,
    });
  }
  // The colored frames are deliberately concentric. A shift changes the gap.
  add('套色内框 · 12 mm','th_red','running',rectangle(78,75,12,12),{underlay:'none',pullCompensationMm:0});
  add('套色外框 · 20 mm','th_navy','running',rectangle(74,71,20,20),{underlay:'none',pullCompensationMm:0});
  return project;
}

async function generate(fabric) {
  const p = coupon(fabric);
  const input = api.normalizeSidecarGeneratePayload(p);
  const {plan,run} = await native.generate(input);
  const web = wasm.generate(input);
  assert.deepEqual(web.stitches,plan.stitches);
  assert.deepEqual(web.colorBlocks,plan.colorBlocks);
  const response = api.buildDigitizeResponse(p,input,plan,run);
  assert.ok(response.validation.ok, json(response.validation));
  const meta = api.StitchPlanService.createPlan({project:p,...response});
  assert.equal(meta.inputDigest, response.run.inputDigest);
  p.runtime.plan = meta;
  p.runtime.run = response.run;
  p.embroidery = response.embroidery;
  p.stitchEditing = api.StitchEditingService.createFromPlan({plan:meta,...response});
  const final = p.stitchEditing.finalDocument;
  p.stitches = final.stitches;
  p.colorBlocks = final.colorBlocks;
  p.runtime.quality = api.VerificationService.run({project:p});
  const archive = api.encodeProject(p);
  const loaded = api.decodeProject(archive);
  assert.deepEqual(loaded.warnings,[]);
  const project = loaded.project;
  const gate = api.evaluateExportReadiness(project);
  assert.ok(gate.ready,json(gate.blockers));
  const sheet = api.buildThreadSheet(project);
  const stats = api.computeStitchMetrics(project.stitches,project.colorBlocks);
  assert.equal(sheet.review,false);
  assert.equal(sheet.footprint,'80 × 80 mm');
  assert.equal(sheet.supplies.length,3);
  assert.equal(sheet.normal,stats.normal);
  assert.equal(project.design.objects.length,12);
  for(const o of project.design.objects) {
    const points = project.stitches.filter(s=>s.kind==='normal' && s.sourceObjectId===o.id);
    assert.ok(points.length>=8,'empty zone '+o.name);
    const xs=points.map(pt=>pt.x), ys=points.map(pt=>pt.y);
    const bounds=api.boundsOfRings(o.rings);
    assert.ok(Math.max(...xs)-Math.min(...xs)>(bounds.maxX-bounds.minX)*0.86 &&
      Math.max(...ys)-Math.min(...ys)>(bounds.maxY-bounds.minY)*0.86,'incomplete zone '+o.name);
  }
  let dst;
  const exporter = new api.ExportService({download:{download:(name,mime,bytes)=>{dst=bytes;return name;}}});
  const result = await exporter.exportDstInMemory({project,finalDocument:project.stitchEditing.finalDocument});
  assert.ok(result.verified && dst);
  const stem = fabric.id.slice('fabric_'.length);
  save(stem+'.aemb',archive);
  save(stem+'.dst',dst);
  const readBack=readFileSync(join(out,stem+'.dst'));
  assert.equal(sha(readBack),sha(dst));
  assert.deepEqual(api.verifyDstPath(readBack,final.stitches),[]);
  const warnings = [...new Set([...response.warnings,...gate.warnings.map(c=>c.detail)])];
  const machine = api.computeStitchMetrics(api.decodeDst(readBack).stitches);
  assert.equal(p.runtime.quality.metrics.tinyStitches,0);
  assert.equal(p.runtime.quality.metrics.longStitches,0);
  assert.ok(!project.stitches.some((pt,i,list)=>pt.kind==='normal' &&
    list[i-1]?.kind!=='normal' && list[i+1]?.kind!=='normal'),stem+' isolated landing');
  assert.ok(machine.normalLength.min>=0.6 && machine.normalLength.max<=fabric.maxStitchLengthMm);
  assert.deepEqual(warnings,[]);
  const row = { stem, normalLength:machine.normalLength, name:p.manifest.name,reference:sheet.reference,width:sheet.widthMm,height:sheet.heightMm,
    normal:stats.normal,trims:stats.trimCount,changes:stats.colorChanges,estimatedSeconds:stats.estimatedSeconds,
    spacings:p.embroidery.objects.slice(1,4).map(o=>o.parameters.densityMm),
    compensation:fabric.defaultPullCompensationMm, verification:result.verification,
    warnings,sha256:sha(dst),projectSha256:sha(archive),physicalTest:'pending' };
  assert.deepEqual({reference:row.reference, sha256:row.sha256, normal:row.normal, trims:row.trims,
    changes:row.changes},baseline[stem],stem+' machine regression');
  const notes = ['待实物试绣 · 120 × 120 mm 绣框 · ' + api.FABRIC_LABELS[fabric.id].note,
    '第一排行距 ' + row.spacings.join(' / ') + ' mm，第二排针向 0° / 45° / 90°，填针补偿 ' + row.compensation + ' mm',
    '剪线 ' + row.trims + ' 次，换色 ' + row.changes + ' 次，软件估时 ' + Math.ceil(row.estimatedSeconds) + ' 秒',
    ...warnings].join('\n');
  save(stem+'.txt','\uFEFF'+api.threadSheetText(sheet,p.manifest.name,notes));
  save(stem+'.json',json({row,palette:p.embroidery.threadPalette,blocks:project.colorBlocks,stitches:project.stitches}));
  report.coupons.push(row);
  console.log(stem, sheet.reference,stats.normal,stats.trimCount,stats.colorChanges,warnings);
  return project;
}

// A copy-only compatibility test. No source project is overwritten, edited or re-digitized.
function migrate(file,source,dir) {
  const before = sha(source);
  const loaded = api.decodeProject(source);
  const notices = loaded.warnings.map(w=>w.code);
  assert.ok(notices.every(code=>['legacy-schema-v1','legacy-schema-v2','asset-recovered'].includes(code)),json(loaded.warnings));
  const project = loaded.project;
  const bytes = api.encodeProject(project);
  const result = api.decodeProject(bytes);
  const after = result.project;
  assert.equal(result.sourceSchemaVersion,api.PROJECT_SCHEMA_VERSION);
  assert.deepEqual(result.warnings,[]);
  for (const path of loaded.files) {
    assert.ok(result.files.includes(path),'unrecognized or dropped member: '+path);
  }
  // v1 used inline data, v3 adds the derived sorted asset index.
  assert.deepEqual(after.design,{...project.design,assetRefs:Object.keys(project.design.assets).sort()});
  for(const key of ['embroidery','stitches','colorBlocks','runtime','stitchEditing','aiWorkspace','sewOuts']) {
    assert.ok(api.canonicalJson(project[key])===api.canonicalJson(after[key]),'changed '+key+' in '+file);
  }
  for(const key of ['versions','reports']) {
    assert.deepEqual(project[key]??[],after[key]??[]);
  }
  assert.deepEqual(project.machineDocuments??{},after.machineDocuments??{});
  const state = api.StitchPlanService.status(project).state;
  assert.equal(api.StitchPlanService.status(after).state,state);
  assert.equal(api.evaluateExportReadiness(project).ready,api.evaluateExportReadiness(after).ready);
  const dst = file.replace(/\.aemb$/i,'.dst');
  let dstChecked=false;
  if (existsSync(dst)) {
    const bytes=readFileSync(dst);
    assert.ok(api.verifyDstRoundTrip(bytes,after.stitches).ok);
    assert.deepEqual(api.verifyDstPath(bytes,after.stitches),[]);
    dstChecked=true;
  }
  const target=join(dir,basename(file));
  save(target,bytes);
  assert.equal(sha(readFileSync(join(out,target))),sha(bytes));
  assert.equal(sha(readFileSync(file)),before);
  report.compatibility.push({file:target,from:loaded.sourceSchemaVersion,to:result.sourceSchemaVersion,
    sourceSha256:before,copySha256:sha(bytes),state,notices,dstChecked});
}

function verifyEdit(p) {
  const point = p.stitches.find((s,i)=>s.kind==='normal' && p.stitches[i-1]?.kind==='normal');
  const moved = api.StitchEditingService.move(p.stitchEditing,[{stitchId:point.id,x:point.x+0.2,y:point.y}]);
  assert.ok(moved.ok);
  const edited = api.StitchEditingService.applyToProject(p,moved.editing);
  const after = api.decodeProject(api.encodeProject(edited)).project;
  assert.ok(after.stitchEditing.finalDocument.edited);
  assert.deepEqual(after.stitches,edited.stitches);
  assert.notEqual(api.buildThreadSheet(p).reference,api.buildThreadSheet(after).reference);
  assert.equal(api.evaluateExportReadiness(after).ready,false);
  assert.deepEqual(api.verifyDstPath(api.encodeDst(after.stitches),after.stitches),[]);
  report.manualEdit = 'replayed, reference changed, recheck required';
}

try {
  mkdirSync(out);
  const first=[];
  for(const profile of api.FABRIC_PROFILES) first.push(await generate(profile));
  verifyEdit(first[0]);
  save('measurements.csv',api.serializeThreadChart([], true));
  for (const [i,folder] of ['golden/compatibility',...sources].entries()) {
    const dir='migration-'+i;
    mkdirSync(join(out,dir));
    const files=readdirSync(folder).filter(file=>/\.aemb$/i.test(file)).sort();
    assert.ok(files.length,folder+' contains no project');
    for (const file of files) {
      const path=join(folder,file);
      migrate(path,readFileSync(path),dir);
    }
  }
  save('validation.json',json(report));
  console.log('Verified',report.coupons.length,'coupons,',report.compatibility.length,'project copies');
} finally { native.disposeNow(); }
