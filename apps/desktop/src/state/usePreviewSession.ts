import { useEffect, useRef, useState } from 'react';
import type { PreviewSession } from '../application/EmbroideryPreviewService';
import { useWorkspace } from './workspace';
import { canJoinDraft, type ImportDraftItem } from './importDraftSlice';

type Display = {item: ImportDraftItem; base: object; solo: boolean; session?: PreviewSession; error?: string};

export function usePreviewSession(item: ImportDraftItem | undefined, solo=false) {
  const { project, actions: {previewImport} } = useWorkspace();
  const [current, setCurrent] = useState<Display>();
  const [attempt, setAttempt] = useState(0);
  const active = useRef<AbortController>();
  const ready = item && canJoinDraft(item, project);
  useEffect(() => {
    if (!item || !ready) return;
    const job = new AbortController();
    active.current = job;
    const timer = window.setTimeout(async () => {
      try {
        const session = await previewImport(item, job.signal, solo);
        if (!job.signal.aborted) setCurrent({item, base:project, solo, session:session ?? undefined,
          error:session ? undefined : '试算已中断'});
      } catch (e) {
        if (!job.signal.aborted) setCurrent({item, base:project, solo, error:(e as Error).message});
      }
    }, 140);
    return () => { clearTimeout(timer); job.abort(); };
  }, [item, project, previewImport, ready, attempt, solo]);
  const display = current && current.item === item && current.base === project && current.solo===solo && ready ? current : undefined;
  return {session:display?.session, error:display?.error, pending:!!ready && !display,
    cancel:() => {
      active.current?.abort();
      if (item) setCurrent({item, base:project, solo, error:'已停止试算，原图和调整参数已保留。'});
    },
    retry:() => { setCurrent(undefined); setAttempt(n => n + 1); }};
}
