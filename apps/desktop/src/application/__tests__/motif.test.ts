import { describe, expect, it } from 'vitest';
import { createEmptyProject, createPathObject, decodeProject, encodeProject } from '@aemb/core';
import { applyArtworkCommit } from '../ArtworkCommitService';
import { arrangeMotif, boundsOf, copyMotif, identity, layoutRisk, motifMembers, placedPaths, projectPlacement, reposition } from '../Motif';
import { derivePreviewAction } from '../../state/previewAction';
import { changeDraft, createImportDraftItem } from '../../state/importDraftSlice';
import { hoopReason } from '../../components/StitchSurface';

function setup() {
  const base=createEmptyProject({id:'trial',name:'trial',appVersion:'1',widthMm:100,heightMm:100});
  const paths=['#990011','#112244'].map((color,index)=>{
    const x=10+index*20;
    return createPathObject({name:'region'+index,fillColor:color,zOrder:index,
      rings:[[{x,y:10},{x:x+10,y:10},{x:x+10,y:20},{x,y:20}]],
      sourceRef:{kind:'raster-trace',assetId:'bitmap',paletteIndex:index,clusterColor:color}});
  });
  const source={sourceId:'flower',sourceName:'花.png',candidateRevisionId:'r1'};
  const placement=reposition(identity('flower'),boundsOf(paths),{x:20,y:25,width:60});
  const objects=placedPaths(paths,placement);
  const {project}=applyArtworkCommit(base,{...source,objects,mode:'append'});
  return {paths,objects,project,source};
}

describe('arranging artwork',()=>{
  it('round-trips the placed motif, preserves order and updates only the original after a rotation and a copy',()=>{
    const {paths,objects,project,source}=setup();
    expect(boundsOf(project.design.objects)).toEqual({x:20,y:25,width:60,height:20});
    expect(paths[0].rings[0][0]).toEqual({x:10,y:10});
    expect(objects.map(o=>o.rings)).toEqual(motifMembers(project.design.objects,'flower').map(o=>o.rings));
    project.embroidery.objects[0].startPoint={x:20,y:25};
    project.embroidery.objects[0].sequence=5;
    arrangeMotif(project,'flower',{rotate:90});
    arrangeMotif(project,'flower',{x:40,y:20});
    expect(project.embroidery.objects[0].startPoint?.x).toBeCloseTo(60);
    expect(project.embroidery.objects[0].startPoint?.y).toBeCloseTo(20);
    const ids=copyMotif(project,'flower','second');
    expect(project.embroidery.objects.slice(2).map(row=>row.designObjectId)).toEqual([...ids].reverse());
    const loaded=decodeProject(encodeProject(project)).project;
    const copies=motifMembers(loaded.design.objects,'second');
    expect(copies).toHaveLength(2);
    expect(copies.every(o=>!o.sourceRef.artworkSourceId)).toBe(true);
    const original=motifMembers(loaded.design.objects,'flower');
    const order=original.map(o=>o.id).reverse();
    const update=placedPaths([...paths].reverse(),projectPlacement(loaded,'flower'));
    update[0].fillColor='#008844';
    const result=applyArtworkCommit(loaded,{...source,objects:update,mode:'update',confirmManual:true});
    expect(result.adoptedObjectIds).toEqual(order);
    expect(motifMembers(result.project.design.objects,'second')).toEqual(copies);
    const b=boundsOf(motifMembers(result.project.design.objects,'flower'));
    expect(b.x).toBeCloseTo(40);
    expect(b.y).toBeCloseTo(20);
    expect(b.width).toBeCloseTo(20);
    expect(b.height).toBeCloseTo(60);
  });
  it('reports layout risks and prevents edits or replacement of locked members',()=>{
    const {objects,project,source}=setup();
    expect(layoutRisk(objects,objects,75,100)).toEqual({outside:true,overlaps:true});
    project.design.objects[1].locked=true;
    expect(()=>arrangeMotif(project,'flower',{x:72})).toThrow(/锁定/);
    expect(()=>applyArtworkCommit(project,{...source,objects,mode:'replace',confirmManual:true})).toThrow(/锁定/);
    expect(boundsOf(project.design.objects).x).toBe(20);
  });
  it('reads legacy paths without inventing a motif',()=>{
    const {paths,project}=setup();
    project.design.objects=paths;
    const restored=decodeProject(encodeProject(project)).project;
    expect(motifMembers(restored.design.objects,'flower')).toEqual([]);
    expect(restored.design.objects[0].sourceRef.motif).toBeUndefined();
  });
  it('undoes only placement inside a temporary draft',()=>{
    const item=createImportDraftItem({id:'svg',kind:'svg',fileName:'x.svg'});
    const placed={...item,...changeDraft(item,{kind:'place',itemId:item.id,placement:{...identity(item.id),dx:12}})};
    expect(placed.placement?.dx).toBe(12);
    expect(changeDraft(placed,{kind:'undo'})?.placement).toBeUndefined();
  });
});

describe('preview decisions',()=>{
  const item=createImportDraftItem({id:'a',fileName:'花.svg',kind:'svg'});
  const o={item,linked:false,hasPattern:false,solo:false,joining:false,ready:true,review:false,locked:false,pending:false,stale:false};
  it('only offers actions that match the actual canvas and scope',()=>{
    expect(derivePreviewAction(o).label).toBe('加入画布');
    expect(derivePreviewAction({...o,hasPattern:true}).label).toBe('追加到画布');
    expect(derivePreviewAction({...o,linked:true}).label).toBe('更新此图案');
    expect(derivePreviewAction({...o,linked:true,item:{...item,status:'done'}}).kind).toBe('edit');
    expect(derivePreviewAction({...o,item:{...item,status:'done'}}).kind).toBe('commit');
    expect(derivePreviewAction({...o,solo:true}).kind).toBe('combine');
    expect(derivePreviewAction({...o,ready:false,pending:true}).disabled).toBe(true);
    expect(derivePreviewAction({...o,review:true}).label).toBe('核对变化');
    expect(derivePreviewAction({...o,locked:true,ready:false}).kind).toBe('locate');
  });
  it('explains why the hoop is suppressed without changing stitches',()=>{
    const {project}=setup();
    project.stitches=[{kind:'normal',x:50,y:50} as typeof project.stitches[number]];
    expect(hoopReason(project,true)).toBe('');
    expect(hoopReason(project,true,true)).toBe('始终全幅');
    expect(hoopReason(project,true,false,true)).toMatch(/网格/);
    expect(hoopReason(project,false)).toMatch(/纯色/);
    expect(project.stitches[0].x).toBe(50);
    project.stitches[0].x=0.3;
    expect(hoopReason(project,true)).toMatch(/边角/);
  });
});
