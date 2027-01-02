// Windows, repo root, after bench-pet-fur.mjs. Use --report to redraw
// reports from an already generated set of controls without retracing.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {api} from './production-api.mjs';

assert.ok(process.argv[2],'node scripts/compare-fur-modes.mjs <trial directory> [--report]');
const out=resolve(process.argv[2]), root=join(out,'controls'), base=resolve('local-samples/fur-20270101');
const pets={pug:['巴哥犬',26.6,46.3],cat:['缅因猫',40,57.9],poodle:['白贵宾',52.1,40.6]};
const names={fixed:'固定 45°',directional:'分区转向',texture:'沿纹理混线',coat:'无标记毛发',guided:'标记毛发'};
const read=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const run=(...args)=>execFileSync(process.execPath,args,{stdio:'inherit',windowsHide:true});
const report=process.argv.includes('--report');
if (!report) mkdirSync(root);
const render=[];
for (const id of Object.keys(pets)) {
  const {guided}=read(join(out,id+'.json'));
  const {strokes,...coat}=guided;
  const {fixed,directional,texture}=read(join(base,id+'-final.json'));
  const variants={fixed:{...fixed,tatamiFaces:true},directional:{...directional,tatamiFaces:true},texture,coat};
  for (const variant of Object.values(variants)) assert.deepEqual(variant.crop,guided.crop);
  const config=join(root,id+'.json');
  if (report) assert.deepEqual(read(config),variants);
  else {
    writeFileSync(config,JSON.stringify(variants,null,2));
    run('scripts/bench-photo.mjs',join(base,id+'.png'),join(root,id),config,'--variants-only');
    render.push(...Object.keys(variants).map(mode=>join(root,id,mode)));
  }
}
if (!report) run('scripts/render-pet-fur.mjs',...render);

// Two maps from the same *sewn* segments. The first uses object membership
// (open colour layers in the three continuous modes), the second axis angle.
const side=600, planes=[];
const angles=[0xc14431,0xcd8516,0x458243,0x087995,0x454dab,0x983986];
const regions=[0x23575c,0x8db698,0xb87e52,0xc3abc5,0xa54e56,0xe2ba75,0x737fa1,0x776662,0x973e71,0x73a5bd];
function maps(project) {
  const areas=new Uint32Array(side*side).fill(0xf4eee1), axes=areas.slice();
  const colors=new Map(project.design.objects.map((o,i)=>[o.id,regions[(i*7)%regions.length]]));
  const bins=angles.map(()=>0);
  const {stitches}=project;
  for (let i=1;i<stitches.length;i++) {
    const b=stitches[i], a=stitches[i-1];
    if (b.kind!=='normal') continue;
    const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
    const k=(Math.round(Math.atan2(dy,dx)*6/Math.PI)+6)%6;
    const n=Math.max(1,Math.ceil(d*10)), color=colors.get(b.sourceObjectId);
    if (d>=0.7) bins[k]+=d;
    for (let j=0;j<=n;j++) {
      const x=Math.floor(5*(a.x+dx*j/n)),y=Math.floor(5*(a.y+dy*j/n));
      for (const p of [x+y*side,x+y*side+1,x+(y+1)*side,x+(y+1)*side+1]) {
        areas[p]=color;
        if (d>=0.7) axes[p]=angles[k];
      }
    }
  }
  planes.push(Buffer.from(areas.buffer),Buffer.from(axes.buffer));
  return bins.map(n=>+n.toFixed(2));
}
const result=[];
const table=['|样本|方案|Tatami 面|开放线对象|普通针|剪线|换色|单针段|过短针|软件质检|',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---|'];
for (const [id,[pet,cx,cy]] of Object.entries(pets)) {
  let geometry,parameters;
  for (const [mode,title] of Object.entries(names)) {
    const path=join(mode==='guided'?out:root,id,mode);
    const {record:r,options}=read(path+'.json');
    const project=api.decodeProject(readFileSync(path+'.aemb')).project;
    assert.equal(project.stitches.filter(s=>s.kind==='normal').length,r.normal);
    assert.deepEqual(options.crop,read(join(out,id+'.json')).guided.crop);
    assert.ok(readFileSync(join(base,id+'.png')).toString('base64')===Object.values(project.design.assets)[0].dataBase64);
    const faces=project.embroidery.objects.filter(o=>o.stitchType==='tatami');
    if (mode==='fixed'||mode==='directional') {
      assert.equal(faces.length,r.objects-r.lines);
      if (mode==='fixed') assert.ok(faces.every(o=>o.parameters.angleDeg===45));
      const current=JSON.stringify(project.design.objects.map(o=>[o.fillColor,!!o.openContours,o.rings]));
      geometry??=current;
      assert.ok(current===geometry,id+' regions differ');
      const settings=project.embroidery.objects.map(o=>{
        const {angleDeg,flowBendDeg,...rest}=o.parameters;
        return [o.stitchType,o.threadColorId,o.sequence,rest];
      });
      parameters??=settings;
      assert.equal(settings.length,parameters.length);
      settings.forEach((value,i)=>assert.deepEqual(value,parameters[i],id+' object '+i+' parameters differ'));
    }
    if (mode==='coat') assert.ok(!options.strokes?.length);
    const status=r.passed?(r.warnings.length?'有提醒':'通过'):'未通过';
    const row={id,pet,cx,cy,mode,title,normal:r.normal,trims:r.trims,changes:r.changes,tatami:faces.length,
      lines:r.lines,singles:r.singleLandingRuns,tiny:r.tiny,status,warnings:r.warnings,directionMm:maps(project)};
    result.push(row);
    table.push('|'+[pet,title,faces.length,r.lines,r.normal,r.trims,r.changes,r.singleLandingRuns,r.tiny,status].join('|')+'|');
  }
}
writeFileSync(join(root,'metrics.json'),JSON.stringify(result,null,2));
writeFileSync(join(root,'comparison.md'),['# 同图五种制版方式','','[全图](overview.png) · [巴哥犬](pug/panels.png) · [缅因猫](cat/panels.png) · [白贵宾](poodle/panels.png) · [逐组提醒与方向线长](metrics.json)','',...table,'',
  '- 前三组沿用旧实验的保护标记，方向组、混线组另有引导。两组结构版已核对所有分区轮廓、颜色和细线位置。闭合面统一用 Tatami，保留开放特征线。逐对象核对针法、线色、序号和参数，仅允许角度与局部弯曲度不同。',
  '- 沿纹理混线使用连续色调。无标记毛发沿用标记版的毛型与裁剪，移除所有笔画。标记组读取同轮已有工程。这三组直接生成开放针路，不共用结构版分区。',
  '- 分区图按设计对象分配示意色并按实际针段叠放，颜色会循环。方向图只统计长度至少 0.7 mm 的普通针，按画布横轴顺时针每 30° 归类，往返同色。眼部取同位置 25 mm 方框。',
  '- 控制组用于研究，软件提醒见各组换线单，尚未实物试绣。',''].join('\n'));
console.log(table.join('\n'));
execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$data=Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $env:FUR_ROOT 'metrics.json') | ConvertFrom-Json
$inputStream=[Console]::OpenStandardInput()
$buf=[byte[]]::new(600*600*4)
$ink=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#204D43'))
$text=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#302C28'))
$big=[Drawing.Font]::new('Microsoft YaHei UI',27,'Bold','Pixel')
$small=[Drawing.Font]::new('Microsoft YaHei UI',17,'Regular','Pixel')
function New-Surface([int]$width,[int]$height) {
    $bm=[Drawing.Bitmap]::new($width,$height)
    $g=[Drawing.Graphics]::FromImage($bm)
    $g.Clear([Drawing.ColorTranslator]::FromHtml('#F8F6F1'))
    $g.InterpolationMode='HighQualityBicubic'
    $g.PixelOffsetMode='HighQuality'
    $g.TextRenderingHint='AntiAliasGridFit'
    return @($bm,$g)
}
$overview,$g=New-Surface 1680 1286
$g.DrawString('宠物刺绣   /   同图五种制版方式',$big,$ink,24,16)
for ($r=0;$r -lt 3;$r++) {
    $first=$data[$r*5]
    $panel,$h=New-Surface 1330 1912
    $h.DrawString(($first.pet+'   /   实际针路与局部仿真'),$big,$ink,21,14)
    $labels=@('针迹仿真','分区或开放线层','针向分布','眼部 25 mm')
    for ($i=0;$i -lt 4;$i++) { $h.DrawString($labels[$i],$small,$text,(22+$i*324),63) }
    for ($c=0;$c -lt 5;$c++) {
        $row=$data[($r*5+$c)]
        $path=if ($row.mode -eq 'guided') { $env:FUR_OUT } else { $env:FUR_ROOT }
        $image=[Drawing.Bitmap]::new((Join-Path $path ($row.id+'/'+$row.mode+'.png')))
        $x=25+$c*328
        $y=108+$r*380
        if ($r -eq 0) { $g.DrawString($row.title,$small,$text,$x,69) }
        $g.DrawImage($image,$x,$y,316,316)
        $g.DrawString(('{0:N0} 针    {1:N0} 次剪线    {2} 次换色' -f $row.normal,$row.trims,$row.changes),$small,$text,$x,($y+326))
        $v=100+$c*348
        $h.DrawImage($image,22,$v,309,309)
        $h.DrawImage($image,[Drawing.RectangleF]::new(994,$v,309,309),[Drawing.RectangleF]::new(($row.cx*14-175),($row.cy*14-175),350,350),'Pixel')
        $image.Dispose()
        $h.DrawString(($row.title+'    /    '+$row.normal+' 针    '+$row.trims+' 次剪线    '+$row.changes+' 次换色'),$small,$ink,22,($v+315))
        foreach ($u in @(346,670)) {
            $pos=0
            while ($pos -lt $buf.Length) {
                $n=$inputStream.Read($buf,$pos,($buf.Length-$pos))
                if (!$n) { throw 'Incomplete map buffer' }
                $pos+=$n
            }
            $map=[Drawing.Bitmap]::new(600,600,'Format32bppRgb')
            $lock=$map.LockBits([Drawing.Rectangle]::new(0,0,600,600),'WriteOnly','Format32bppRgb')
            [Runtime.InteropServices.Marshal]::Copy($buf,0,$lock.Scan0,$buf.Length)
            $map.UnlockBits($lock)
            $h.DrawImage($map,$u,$v,309,309)
            $map.Dispose()
        }
    }
    $h.DrawString('针向',$small,$text,22,1848)
    $i=0
    foreach ($hex in $env:FUR_ANGLES.Split(',')) {
        $swatch=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($hex))
        $h.FillRectangle($swatch,(78+93*$i),1851,18,18)
        $h.DrawString((($i*30).ToString()+'°'),$small,$text,(103+93*$i),1848)
        $swatch.Dispose()
        $i++
    }
    $h.DrawString('顺时针轴向   /   普通针 ≥ 0.7 mm   /   分区按对象着色   /   尚未试绣',$small,$text,670,1848)
    $panel.Save((Join-Path $env:FUR_ROOT ($first.id+'/panels.png')),[Drawing.Imaging.ImageFormat]::Png)
    $panel.Dispose()
    $h.Dispose()
}
$g.DrawString('统一仿真    120 mm 画布   /   线径 0.38 mm   /   光照 225°     ·     前两列为结构照片，闭合面使用 Tatami     ·     对照组仅供研究，尚未实物试绣',$small,$text,25,1241)
$overview.Save((Join-Path $env:FUR_ROOT 'overview.png'),[Drawing.Imaging.ImageFormat]::Png)
$overview.Dispose()
$g.Dispose()
`],{windowsHide:true,input:Buffer.concat(planes),env:{...process.env,FUR_OUT:out,FUR_ROOT:root,
  FUR_ANGLES:angles.map(c=>'#'+c.toString(16).padStart(6,'0')).join(',')}});
