import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { readArtwork } from '../lib/localFile';
import type { ImageSourcePayload, PickedDesignFile } from '../shared/contracts';
import { useWorkspace } from './workspace';

type InputOptions = { enabled: boolean } & ({ mode: 'import' } | {
  mode?: 'reference';
  onImage: (image: ImageSourcePayload) => void;
  onProject?: (file: File) => void;
  onImport?: (file: Exclude<PickedDesignFile, { kind: 'image' }>) => void;
});

/** Route files once, even when dropped over the preview or side panels. */
export function useArtworkInput(options: InputOptions) {
  const { actions, project, projectEpoch } = useWorkspace();
  const [failures,setFailures] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const active = useRef<AbortController>();
  const sessionId = options.mode === 'import' ? undefined : project.aiWorkspace?.activeSessionId;

  useLayoutEffect(() => {
    setLoading(false);
    setFailures([]);
    setDragging(false);
    return () => {
      active.current?.abort();
      active.current = undefined;
    };
  }, [options.enabled, options.mode, project.manifest.id, projectEpoch, sessionId]);

  const load = async (files: FileList, drop = false) => {
    if (!options.enabled || !files.length || document.querySelector('[role=dialog]')) return;
    if (options.mode !== 'import' && files.length > 1) {
      actions.notify('warn', '请一次选择一张图片。');
      return;
    }
    if (active.current && options.mode === 'import') {
      actions.notify('warn', '正在读取文件，请稍后再拖入。');
      return;
    }
    active.current?.abort();
    const job = active.current = new AbortController();
    // The browser clears DataTransfer.files when the drop event returns.
    const batch = Array.from(files);
    const skipped:string[]=[];
    setFailures([]);
    setLoading(true);
    try {
      let background = false;
      for (const file of batch) {
        if (job.signal.aborted) return;
        if (drop && /\.aemb$/i.test(file.name)) {
          if (options.mode !== 'import' && options.onProject) options.onProject(file);
          else skipped.push(file.name+' · 请从首页打开 .aemb 项目。');
          continue;
        }
        try {
          const picked = await readArtwork(file);
          if (job.signal.aborted) return;
          if (options.mode === 'import') {
            if (picked.kind === 'embroidery' && batch.length > 1) {
              skipped.push(file.name+' · 机器文件请单独拖入以查看原始针迹。');
              continue;
            }
            if (await actions.startImportPick(picked, job.signal, background)) background = true;
          } else if (picked.kind === 'image') options.onImage(picked);
          else if (drop && options.onImport) options.onImport(picked);
          else actions.notify('warn', '请选择 PNG、JPEG、WebP 或 BMP 图片。其他格式请使用「导入文件」。');
        } catch (error) {
          if (!job.signal.aborted) skipped.push(file.name+' · '+(error as Error).message);
        }
      }
    } finally {
      if (active.current === job) {
        active.current = undefined;
        setLoading(false);
        if(skipped.length) {
          setFailures(skipped);
          actions.notify('warn',skipped.length===1 ? skipped[0] : '有 '+skipped.length+' 个文件未导入，请查看导入列表。');
        }
      }
    }
  };

  useEffect(() => {
    if (!options.enabled) return;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (options.enabled && !document.querySelector('[role=dialog]')) setDragging(true);
    };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      setDragging(false);
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      void load(e.dataTransfer.files, true);
    };
    const paste = (e: ClipboardEvent) => {
      if (!options.enabled || !e.clipboardData?.files.length) return;
      e.preventDefault();
      void load(e.clipboardData.files);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  });
  return { loading, dragging, load, failures, clearFailures:()=>setFailures([]) };
}
