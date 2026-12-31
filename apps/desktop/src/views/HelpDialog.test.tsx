import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useWorkspace, type Workspace } from '../state/workspace';
import { HelpDialog } from './LauncherView';

vi.mock('../state/workspace', () => ({ useWorkspace: vi.fn() }));

function renderHelp(screen: 'launcher' | 'workbench', hasOpenProject: boolean, busy: 'open' | null = null) {
  vi.mocked(useWorkspace).mockReturnValue({ shell: { screen }, hasOpenProject, busy } as Workspace);
  return renderToStaticMarkup(<HelpDialog onClose={vi.fn()} />);
}

describe('入门帮助', () => {
  it('首次打开时说明绣字、导入预览、项目保存和上机导出的不同操作', () => {
    const html = renderHelp('launcher', false);
    expect(html).toContain('新建示例项目');
    expect(html).toMatch(/空白画布.*添加绣字.*属性.*编辑绣字/);
    expect(html).toMatch(/体验本地制版.*高级试调.*加入画布.*AI.*加入画布/);
    expect(html).toMatch(/拖入多张图片.*切换预览.*追加到画布.*更新此图案/);
    expect(html).toMatch(/金色圆框.*正方形.*棉麻.*装饰不影响导出/);
    expect(html).toMatch(/Ctrl\+S.*\.aemb.*打开项目.*未采用的导入预览/);
    expect(html).toMatch(/质检.*导出 DST.*换线单.*回读.*试绣/);
  });

  it('有在编项目时从首页回到工作台，避免误建示例', () => {
    const html = renderHelp('launcher', true);
    expect(html).toContain('<span>继续编辑</span>');
    expect(html).not.toContain('新建示例项目');
    expect(renderHelp('launcher', true, 'open')).toMatch(/<button[^>]*disabled[^>]*><span>继续编辑/);
  });

  it('工作台内查看帮助只需关闭弹窗', () => {
    const html = renderHelp('workbench', true);
    expect(html).toContain('知道了');
    expect(html).not.toContain('<span>继续编辑</span>');
    expect(html).not.toContain('新建示例项目');
  });
});
