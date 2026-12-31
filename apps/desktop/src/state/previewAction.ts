import type { ImportDraftItem } from './importDraftSlice';

type Options = {
  item?: ImportDraftItem;
  linked:boolean;
  hasPattern:boolean;
  solo:boolean;
  joining:boolean;
  ready:boolean;
  review:boolean;
  locked:boolean;
  pending:boolean;
  stale:boolean;
  error?:string;
};

export function derivePreviewAction(o:Options) {
  const name = '“'+o.item?.fileName+'”';
  const label = o.linked ? '更新此图案' : o.hasPattern ? '追加到画布' : '加入画布';
  const intent = o.linked ? '只更新'+name+'，其他图案保留。'
    : o.hasPattern ? '追加'+name+'，保留已有图案。' : '将'+name+'加入空白画布。';
  const action = (kind:'wait'|'edit'|'locate'|'combine'|'commit', title:string, hint:string) =>
    ({kind,label:title,hint,disabled:kind==='wait'});
  if(o.joining) return action('wait','正在处理…','请稍候');
  if(o.linked && o.item?.status==='done') return action('edit','到画布编辑','已加入画布，可直接编辑分区和针迹。');
  if(o.locked) return action('locate','定位锁定对象','更新会影响锁定分区。请先解锁，试调会保留。');
  if(!o.ready) return action('wait',label,o.stale?'画布尺寸已变化，请重新分区。':
    o.pending?'正在计算绣效…':o.error ?? o.item?.error ??
    (o.item?.status==='cancelled'?'分区已停止，可重新预览。':'等待有效的分区与针迹。'));
  if(o.solo) return action('combine','查看组合预览','当前只显示此图，加入前请确认组合效果。');
  return action('commit',o.review?'核对变化':label,intent);
}
