import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useWorkspace, type Workspace } from '../state/workspace';
import { ModelSetupDialog } from './ModelSetupDialog';

vi.mock('../state/workspace', () => ({ useWorkspace: vi.fn() }));

function renderSettings(platform: string, secureStorageAvailable?: boolean) {
  vi.mocked(useWorkspace).mockReturnValue({
    appInfo: { platform },
    aiProviderStatus: secureStorageAvailable === undefined ? null : { providers: [], secureStorageAvailable },
  } as Workspace);
  return renderToStaticMarkup(<ModelSetupDialog onClose={vi.fn()} />);
}

describe('AI 设置的密钥提示', () => {
  it('将本机加密和服务端使用说明关联到密钥输入框', () => {
    const html = renderSettings('win32', true);
    expect(html).toMatch(/aria-describedby="ai-key-hint".*type="password"/);
    expect(html).toMatch(/id="ai-key-hint".*本机加密保存 API Key.*不会写入作品文件.*发送给所选服务/);
  });

  it('区分浏览器预览、系统加密不可用和未确认状态', () => {
    expect(renderSettings('browser', false)).toMatch(/当前页面内存.*刷新或关闭后清除.*发送给所填服务/);
    expect(renderSettings('win32', false)).toContain('无法保存 API Key');
    expect(renderSettings('win32')).toContain('尚未确认本机加密存储');
  });

  it('在非安全网页上禁止输入密钥', () => {
    vi.stubGlobal('window', { isSecureContext: false });
    try {
      const html = renderSettings('browser', false);
      expect(html).toMatch(/id="ai-api-key"[^>]*disabled/);
      expect(html).toContain('当前页面连接不安全');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
