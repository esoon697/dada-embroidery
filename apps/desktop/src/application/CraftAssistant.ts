import type { ImageTraceOptions, RegionEdit } from '@aemb/core';

export type CraftRequest = {
  instruction: string;
  model: string;
  selection: 'line' | 'face' | 'none';
  serviceId: string;
};
export type CraftProposal =
  | { scope:'selected'; patch:RegionEdit }
  | { scope:'image'; patch:Partial<ImageTraceOptions> };

const bounds:Record<string,[number,number]>={
  angleDeg:[0,179],flowBendDeg:[-35,35],maxColors:[2,16],detail:[0,100],scalePercent:[10,100],furDensity:[75,115],
};
export const invalidCommand = '无法安全识别指令。请指定全图参数，或选中一个区域后修改针法。';

export function validateCraftProposal(input:unknown, selection:CraftRequest['selection']): CraftProposal {
  const fail=():never=>{throw new Error(invalidCommand);};
  if (!input || typeof input!=='object' || Object.keys(input).length!==2) return fail();
  const {scope,patch}=input as Record<string,unknown>;
  if (!patch || typeof patch!=='object' || Array.isArray(patch) || Object.keys(patch).length===0) return fail();
  const local=scope==='selected', line=selection==='line';
  if (local ? selection==='none' : scope!=='image') return fail();
  const allowed=local ? ['color','technique','spacingMm',...(line?[]:['angleDeg','flowBendDeg'])]
    : ['maxColors','detail','scalePercent','angleDeg','mode','removeBackground','furStyle','furDensity'];
  const settings=patch as Record<string,unknown>;
  if (settings.mode==='fur' && 'angleDeg' in settings) return fail();
  if (settings.mode!=='fur' && ('furStyle' in settings || 'furDensity' in settings)) return fail();
  for (const [k,v] of Object.entries(settings)) {
    if (!allowed.includes(k)) return fail();
    if (k==='color') { if (typeof v!=='string' || !/^#[a-f\d]{6}$/i.test(v)) return fail(); }
    else if (k==='technique') {
      if (!(line?['running','bean']:['tatami','satin']).some(t=>t===v)) return fail();
    } else if (k==='mode') {
      if (!['auto','flat','portrait','tone','fur'].some(t=>t===v)) return fail();
    } else if (k==='furStyle') {
      if (!Object.values(coats).some(t=>t===v)) return fail();
    } else if (k==='removeBackground') { if (typeof v!=='boolean') return fail(); }
    else {
      const [min,max]=k==='spacingMm' ? (line?[0.8,6] as const:[0.25,1.2] as const) : bounds[k]!;
      if (typeof v!=='number' || !Number.isFinite(v) || v<min || v>max || ((k==='maxColors'||k==='furDensity') && !Number.isInteger(v))) return fail();
    }
  }
  if (settings.technique==='satin' && settings.flowBendDeg) return fail();
  return {scope,patch:{...settings}} as CraftProposal;
}

const colors:Record<string,string>={红:'#b63238',黑:'#171717',白:'#f8f6f1',蓝:'#2259a5',绿:'#367446',金:'#c99a46'};
const techniques:Record<string,string>={缎面:'satin',榻榻米:'tatami',平针:'running',三重针:'bean'};
const modes:Record<string,string>={结构照片:'portrait',连续色调:'tone',动物毛发:'fur',平面图稿:'flat',自动识别:'auto'};
const coats:Record<string,string>={短毛:'short',长毛:'long',卷毛:'curly',绒毛:'plush'};

// Match the entire instruction. Never accept a partially understood suffix
// such as a negation, a second target, or a request to export.
export function parseCraftCommand(text:string,selection:CraftRequest['selection']):CraftProposal {
  const source=text.trim().replace(/\s/g,'').replace(/[。！]$/,'');
  const global=/^(全图|整图|图片)/.test(source);
  const local=/^(选区|这里|此处|当前区域|选中区域)/.test(source);
  const clauses=source.replace(/^(全图|整图|图片|选区|这里|此处|当前区域|选中区域)/,'').split(/[，,、]/);
  const patch:Record<string,unknown>={};
  let scope:CraftProposal['scope']|undefined=global?'image':local?'selected':undefined;
  const add=(key:string,value:unknown,target:CraftProposal['scope'])=>{
    if ((scope && scope!==target) || Object.hasOwn(patch,key)) throw new Error(invalidCommand);
    scope=target; patch[key]=value;
  };
  for (const part of clauses) {
    const s=part.replace(/^(改成|改为|换成|调成|使用|设为|用)/,'');
    let m:RegExpMatchArray|null;
    if ((m=s.match(/^(?:最多|限制到|减少到)?(\d+)色$/))) add('maxColors',+m[1]!,'image');
    else if (Object.hasOwn(coats,s)) add('furStyle',coats[s],'image');
    else if ((m=s.match(/^毛束密度(\d+)%?$/))) add('furDensity',+m[1]!,'image');
    else if ((m=s.match(/^(细节|缩放|大小)(?:设为|调到|改为)?(\d+)%?$/))) add(m[1]==='细节'?'detail':'scalePercent',+m[2]!,'image');
    else if ((m=s.match(/^(针向|角度|弯曲)(?:设为|改为|调到)?(-?\d+)[度°]?$/)))
      add(m[1]==='弯曲'?'flowBendDeg':'angleDeg',+m[2]!,global?'image':'selected');
    else if ((m=s.match(/^(?:针距|行距)(?:设为|改为|调到)?(\d*\.?\d+)(?:mm|毫米)?$/i))) add('spacingMm',+m[1]!,'selected');
    else if (/^#[0-9a-f]{6}$/i.test(s)) add('color',s,'selected');
    else if (/^[红黑白蓝绿金]色?$/.test(s)) add('color',colors[s[0]!],'selected');
    else if (Object.hasOwn(techniques,s)) add('technique',techniques[s],'selected');
    else if (Object.hasOwn(modes,s)) add('mode',modes[s],'image');
    else if (/^(保留|去除|去掉)背景$/.test(s)) add('removeBackground',s!=='保留背景','image');
    else throw new Error(invalidCommand);
  }
  if (patch.furStyle && !patch.mode) patch.mode='fur';
  return validateCraftProposal({scope,patch},selection);
}

export function describeProposal(proposal:CraftProposal) {
  const labels:Record<string,string>={color:'线色',technique:'针法',angleDeg:'针向',spacingMm:'间距 mm',
    flowBendDeg:'弯曲',scalePercent:'尺寸 %',mode:'模式',removeBackground:'去背景',detail:'细节',maxColors:'最多线色',
    furStyle:'毛发类型',furDensity:'毛束密度 %'};
  const values=Object.fromEntries(Object.entries({...techniques,...modes,...coats}).map(([k,v])=>[v,k]));
  return (proposal.scope==='image'?'全图 · ':'选区 · ')+Object.entries(proposal.patch)
    .map(([k,v])=>labels[k]+' '+(typeof v==='boolean'?(v?'是':'否'):values[String(v)]??v)).join('，');
}
