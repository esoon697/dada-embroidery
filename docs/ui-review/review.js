// Static design studies. Icon paths mirror the desktop icon set.
const paths = {
  "system": "M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 17v4M8 21h8",
  "light": "M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  "dark": "M20.8 14.2A9.1 9.1 0 0 1 9.8 3.2a9.1 9.1 0 1 0 11 11Z",
  "folder": "M2 18V6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM2 10h20",
  "check": "M4 12.5 9 17.5 20 6.5",
  "chevronDown": "M6 10l6 6 6-6",
  "chevronRight": "M10 6l6 6-6 6",
  "chevronLeft": "M14 6l-6 6 6 6",
  "chevronUp": "M6 14l6-6 6 6",
  "eye": "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  "unlock": "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2",
  "lock": "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  "layers": "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5",
  "target": "M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  "rotateCw": "M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5",
  "rotateCcw": "M4 12a8 8 0 1 1 2.3 5.6M4 4v5h5",
  "alert": "M12 3 2.5 20h19zM12 9v5M12 17v.5",
  "settings": "M4 7h3m4 0h9M4 17h9m4 0h3M7 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
  "info": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8v.5",
  "arrowRight": "M4 12h16m-7-7 7 7-7 7",
  "needle": "M19 3l-9 9M8 10l-2 8 8-2M15 3h4v4",
  "spool": "M4 3h16v3H4zM4 18h16v3H4zM6 6v12M18 6v12M6 10l12-4M6 14l12-4M6 18l12-4",
  "help": "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M9 9a3 3 0 1 1 4 2.8q-1 .4-1 2.2M12 17v.4",
  "download": "M12 3v12m0 0 4-4m-4 4-4-4M4 19h16",
  "fit": "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  "flipV": "M3 12h18M7 8l5-5 5 5M7 16l5 5 5-5",
  "flipH": "M12 3v18M8 7l-5 5 5 5M16 7l5 5-5 5",
  "pen": "M4 20l4-1L19 8l-3-3L5 16zM14 5l5 5",
  "editor": "M4 20l4-1 10-10-3-3L5 16l-1 4zM14 6l3 3",
  "copy": "M8 8h11v12H8zM5 16V4h11",
  "grid": "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  "nodes": "M5 5h4v4H5zM15 5h4v4h-4zM10 15h4v4h-4zM9 7h6M7 9v4h6M17 9v4h-2",
  "plus": "M12 5v14M5 12h14",
  "move": "M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3",
  "more": "M5 12h.1M12 12h.1M19 12h.1",
  "link": "M10 13.5a4 4 0 0 0 5.7 0l4-4a4 4 0 0 0-5.7-5.7l-2 2M14 10.5a4 4 0 0 0-5.7 0l-4 4a4 4 0 0 0 5.7 5.7l2-2",
  "menu": "M4 6h16M4 12h16M4 18h16",
  "swatches": "M4 3h6v15a3 3 0 0 1-6 0zM10 10l5-5 4 4-9 10M14 15h7v6H7M7 17v.2",
  "sliders": "M4 6h6m4 0h6M4 12h2m4 0h10M4 18h10m4 0h2M10 4v4M7 10v4M15 16v4",
  "save": "M5 3h11l3 3v15H5zM8 3v6h8V3M8 14h8v7H8z",
  "undo": "M9 7 4 12l5 5M4 12h9a6 6 0 0 1 6 6",
  "redo": "M15 7l5 5-5 5M20 12h-9a6 6 0 0 0-6 6"
};

const assets = '../../apps/desktop/src/assets/';
const icon = (id, size=17) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${id==='more'?3.6:1.75}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[id]}"/></svg>`;
const pair=(a,b)=>`<span class="pair">${a}${b}</span>`;
const arrow=icon('chevronRight',15);
const line=(left,right)=>`<div class="line"><span>${left}</span>${right}</div>`;
const heading=(left,right='')=>`<div class="bodyhead"><span>${left}</span>${right}</div>`;
const section=content=>`<div class="section">${content}</div>`;
const card=content=>`<div class="card">${content}</div>`;
const select=label=>`<span class="picker">${label}${icon('chevronDown',16)}</span>`;
const val=label=>`<span class="val">${label}</span>`;
const mini=label=>`<small>${label}</small>`;
const link=label=>`<span class="link">${label}</span>`;
const toggle=(on=true)=>`<span class="switch ${on?'':'off'}"></span>`;
const range=percent=>`<div class="range"><i style="width:${percent}%"></i></div>`;
const more=(title,desc='')=>`<div class="more">${title}${mini(desc)}${arrow}</div>`;
const tabs=(names,active=0,style='tabs')=>`<div class="${style}">${names.map((entry,i)=>`<span class="${active===i?'active':''}">${entry}</span>`).join('')}</div>`;
const inspector = tabs(['属性','针法','工艺','质检']);
const colors=['#b43d33','#e78160','#e7b341','#e6ce9e','#71955c','#2b6655','#233f36','#784934'];
function swatches(compact=false, checked=false){
  return `<span class="samples ${compact?'tiny':''}">${colors.slice(0,compact?5:8).map((hex,i)=>`<i class="swatch ${checked&&i===0?'mark':''}" style="--d:${hex}"></i>`).join('')}</span>`;
}
function subject(edit=false){
  return `<div class="subject">${edit?'<div class="thumb"></div>':`<img alt="" src="${assets}botanical.webp">`}
    <div><strong>${edit?'花瓣 03':'春日花束.png'}</strong>
    ${mini(edit?'春日花束　/　单个分区':'640 × 641 px　·　16 个分区')}</div>
    ${edit?pair(icon('eye',18),icon('unlock',18)):icon('more',20)}</div>`;
}
const header = `<div class="header">图案调整<span class="status">${icon('check',15)}预览就绪</span></div>`;
const footer=(edit=false, hasPattern=false)=>`<div class="footer">${edit?'':'<span class="quiet">返回画布</span>'}<div class="action">${edit?'更新针迹':`${hasPattern?'追加到画布':'加入画布'} ${icon('arrowRight',17)}`}</div></div>`;
const warning=`<div class="alert">${icon('alert',15)}图案可能重叠<strong>检查位置</strong>${arrow}</div>`;
const exp='连续色调 <em>实验</em>';
const caution=`<div class="note" style="margin-top:10px">剪线可能增加，建议先试绣。</div>`;
const lock=mini(pair(icon('link',14),'等比 · mm'));
const dimensions=(edit,which='both')=>{
  const values=edit?['21.82','16.48','46.25','23.60']:['109.31','109.66','5.37','5.19'];
  const entries=['宽','高','X','Y'].map((name,i)=>`<div class="field"><span>${name}</span>${values[i]}</div>`);
  return `<div class="grid">${(which==='size'?entries.slice(0,2):which==='position'?entries.slice(2):entries).join('')}</div>`;
};
const transform=(edit,variant)=>{
  const labels=['居中','左转 90°','右转 90°','水平翻转','垂直翻转','适合画布'];
  const icons=['target','rotateCcw','rotateCw','flipH','flipV','fit'];
  return `<div class="transform ${edit?'twice':''}">${icons.slice(0,edit?6:3).map((name,i)=>{
    const label=variant==='C'&&edit?'':labels[i];
    return `<div class="icon" title="${labels[i]}">${icon(name,variant==='B'?20:17)}${label}</div>`;
  }).join('')}</div>`;
};
function step(id,name,summary){
  return `<div class="step"><div class="medallion">${icon(id,18)}</div>
    <div style="flex:1"><strong>${name}</strong>${mini(summary)}</div>${arrow}</div>`;
}
const steps=(...items)=>`<div class="steps">${items.join('')}</div>`;
const cardTitle=(name,suffix='')=>`<div class="element">${name}${pair(suffix,icon('chevronUp',16))}</div>`;
const canvas=mini('画布 120 × 120 mm');
const position=(v,edit=false)=>dimensions(edit)+transform(edit,v);
const mode=line('制版方式',select(exp));
const background=line('忽略纯色背景',toggle());
const thread=pair(`<i class="swatch" style="--d:${colors[0]}"></i>`,'朱红');
const palette=`<div class="colorline">${swatches(false,true)}${icon('chevronRight')}</div>`;
const threadInfo=()=>line('当前线色',select(thread))+palette;
const regionTabs=(page=0)=>tabs(['排版','分区','线色'],page);
const brush=more(pair(icon('pen'),'局部修整'),'保护、擦除与恢复');
const adv=more('高级设置','细节 95 · 保留细线');
const advanced=()=>line('指定针向',toggle(false))
  +line('细节',val('95'))+range(95)+line('忽略杂点',val('0.5 mm'))
  +line('保留更多细线',toggle())+line('背景容差',val('18'));
const method=()=>mode+caution;
function adjust(v,inContext=false){
  if(v==='A')return subject()+
    section(heading('尺寸与位置',lock)+position(v)+warning)+
    section(heading('分区设置',mini('最多 16 色'))+mode+background)+
    more('更多分区参数','自定义')+more('线色',pair(swatches(true),'8 色'));
  if(v==='B')return (inContext?'':subject())+
    card(cardTitle('尺寸与位置',lock)+position(v)+`<div class="row" style="margin-top:14px">${canvas}${mini('左上角为原点')}</div>`+(inContext?'':warning))+
    steps(step('layers','分区设置','连续色调（实验） · 最多 16 色'),
          step('pen','局部修整','保护细节、擦除或恢复'),
          step('swatches','线色',pair(swatches(true),'实际 8 色')));
  return regionTabs()+subject()+
    section(heading('尺寸',lock)+dimensions(false,'size'))+
    section(heading('位置',mini('左上角为原点'))+dimensions(false,'position')+transform(false,v))+
    section(heading('画布',mini('mm'))+`<div class="hero">${pair(icon('grid',16),'当前尺寸')}<b>120 × 120</b></div>`+warning)+
    more('分区摘要','连续色调 · 实际 8 色');
}
function edit(v){
  if(v==='A')return subject(true)+
    section(heading('尺寸与位置',lock)+position(v,true))+
    section(heading('绣线',mini('绣序 03'))+threadInfo())+
    more('针法设置','榻榻米')+more('对象信息','矢量路径 · 42 个节点');
  if(v==='B')return subject(true)+
    card(cardTitle('尺寸与位置',lock)+position(v,true))+
    card(cardTitle('绣线',mini('绣序 03'))+threadInfo())+
    steps(step('nodes','对象信息','矢量路径 · 42 个节点'));
  return subject(true)+
    section(heading('变换',lock)+position(v,true))+
    section(heading('绣线',mini('绣序 03'))+threadInfo()+line('针法',pair('榻榻米',arrow)))+
    more('路径信息','42 个节点')+more('更多操作','复制、简化与删除');
}
function detail(v){
  const percent=line('分区范围',val('100%'))+(v==='B'?range(100):'');
  const count=line('最多颜色数',val('16'));
  const fold=more('尺寸与位置','109.31 × 109.66 mm');
  if(v==='A')return fold+
    section(heading('分区设置',link('切换预设'))+method()+line('分区范围',val('100%'))+count+background)+
    section(heading('高级设置',icon('chevronUp'))+advanced())+brush;
  if(v==='B')return steps(step('move','尺寸与位置','109.31 × 109.66 mm'))+
    card(cardTitle('分区设置',link('切换预设'))+method()+percent+count+background+
    `<div style="height:14px"></div>`+adv)+steps(step('pen','局部修整','保护细节、擦除或恢复'),step('swatches','线色',pair(swatches(true),'实际 8 色')));
  return regionTabs(1)+section(heading('制版参数',link('切换预设'))+mode+caution+percent+count+background)+
    section(heading('高级设置',icon('chevronUp'))+advanced())+brush;
}

const names={A:'分组直排',B:'按任务展开',C:'分页精调'};
const homeNames={A:'保留打开项目，收起低频操作',B:'全图标工具栏',C:'单一菜单'};
const homeMeta={A:'外观常驻 · 更多菜单展开',B:'悬停或聚焦显示操作名称',C:'打开项目常驻 · 其余入口收进菜单'};
const pages=['图案调整','编辑面板','分区设置','首页顶栏','工作台示意'];
function label(v,page){
  return `<div class="subhead"><b>${v}</b><strong>${page===3?homeNames[v]:names[v]}</strong><span>${page===3?homeMeta[v]:pages[page]}</span></div>`;
}
function home(v){
  const utility=(id,on=false)=>`<span class="icon ${on?'on':''}">${icon(id,19)}</span>`;
  const open=`<span class="file">${icon('folder',18)}打开项目</span><i class="vline"></i>`;
  const items=v==='A'?open+utility('system')+utility('more',true):v==='B'?
    `<span class="align-end"></span>${utility('folder')}<i class="vline"></i>${utility('system')}${utility('settings',true)}${utility('help')}${utility('download')}`:
    open+utility('menu',true);
  const option=(id,name,tail='')=>line(pair(icon(id),name),tail);
  const pop=v==='B'?'AI 设置':(v==='C'?option('system','外观',mini(pair('跟随系统',arrow))):'')+
    option('settings','AI 设置')+option('help','帮助')+option('download','下载桌面版');
  return `<div class="homebox">
    <div class="home"><img src="${assets}dadastitch-logo.svg" alt="DaDaStitch">
      <span class="resume pair"><b>继续编辑</b><small>春日花束 · 已保存</small>${icon('arrowRight',16)}</span>${items}</div>
    <div class="wall"><div class="caption"><strong>刺绣创作室</strong><h2>今天想绣点什么？</h2></div><div class="ring"></div></div>
    <div class="pop">${pop}</div></div>`;
}
function panel(v,page){
  const contents=[adjust,edit,detail][page](v);
  return `<div class="panel ${page===2?'details':''}">${page===1?inspector:header}<div class="body">${contents}</div>${footer(page===1,page===0)}</div>`;
}
let index=0, reversed=false;
function show(page){
  index=page;
  document.getElementById('pages').innerHTML=pages.map((title,i)=>`<button aria-pressed="${i===page}">${title}</button>`).join('');
  const board=document.getElementById('board');
  if(page===4){
    board.className='context';
    board.innerHTML=workbench(reversed);
    return;
  }
  board.className=page===3?'homes':'columns';
  board.innerHTML=['A','B','C'].map(v=>`<div class="${v} ${(v==='C')!==reversed?'dark':''}">${label(v,page)}${page===3?home(v):panel(v,page)}</div>`).join('');
}
document.getElementById('pages').onclick=e=>{
  if(e.target.matches('button'))show(pages.indexOf(e.target.innerText));
};
document.getElementById('theme').onclick=()=>{reversed=!reversed;show(index)};
show(0);

function workbench(dark){
  const imports=[['botanical','春日花束'],['moon','月夜小熊'],['peaks','日照雪山']];
  const items=imports.map(([image,title],idx)=>`<div class="subject ${idx===0?'selected':''}"><img alt="" src="${assets}${image}.webp"><div><strong>${title}.png</strong>${mini(idx===0?'当前预览':'可加入')}</div>${icon('more')}</div>`).join('');
  const right=adjust('B',true);
  return `<div class="context-frame ${dark?'dark':''}"><div class="homebox">
    <header class="home">
      <span class="pair">${icon('chevronLeft',16)}首页</span><i class="vline"></i>
      <span class="pair"><b>春日绣集</b>${icon('chevronDown',16)}</span>
      ${mini('3 份临时预览')}
      <div class="mid">${tabs(['AI 创作','导入'],1,'seg')}</div>
      <div class="tools align-end">${icon('system',19)}${icon('undo',19)}${icon('redo',19)}${icon('save',19)}</div>
    </header>
    <div class="studio">
      <div class="queue">
        <div class="element">本次导入 ${link(pair(icon('plus'),'添加文件'))}</div>${items}
      </div>
      <div class="stage">
        <div class="ring"></div>
        <div class="viewbar">${tabs(['原图','绣效','分区','细节对照'],1,'seg')}<i class="vline"></i>${pair(icon('settings',17),'高级试调')}</div>
        <div class="scene-stats">120 × 120 mm　 ·　 11,327 针　 ·　 8 色　 ·　 约 20 分钟</div>
      </div>
      <div class="B"><div class="panel">${header}
        <div class="body"><div class="subject"><img src="${assets}botanical.webp" alt=""><div><strong>春日花束.png</strong>${mini('16 个分区　·　尚未加入画布')}</div>${icon('more',20)}</div>${right}</div>
        <div class="footer"><span class="quiet">返回画布</span><div class="action">加入画布 ${icon('arrowRight')}</div></div>
      </div></div>
    </div>
  </div></div>`;
}
