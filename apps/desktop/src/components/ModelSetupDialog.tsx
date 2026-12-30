import { useState } from 'react';
import { useWorkspace } from '../state/workspace';
import { errorText } from '../state/workspaceHelpers';
import { Button } from './Controls';
import { Icon } from './Icons';
import { Select } from './Select';

const imageName = /image|dall-e|flux|imagen|绘图|生图/i;

export function ModelSetupDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const { aiProviderStatus, aiVerified, actions, aiBusy, appInfo } = useWorkspace();
  const secure = aiProviderStatus?.secureStorageAvailable;
  const browser = appInfo?.platform === 'browser';
  const insecurePage = browser && typeof window !== 'undefined' && !window.isSecureContext;
  const keyHint = browser
    ? insecurePage
      ? '当前页面连接不安全。请通过 HTTPS、localhost 或 127.0.0.1 打开网页版后再填写密钥。'
      : '密钥只保留在当前页面内存中，刷新或关闭后清除。获取模型、生图和修图时会发送给所填服务，请确认地址可信。'
    : secure
      ? '系统会在本机加密保存 API Key，密钥不会写入作品文件。获取模型、生图或修图时，密钥会发送给所选服务，请确认服务地址可信。'
      : secure === false
        ? '系统加密存储不可用，无法保存 API Key。获取模型时仍会向所填服务发送密钥，请确认地址可信。'
        : '尚未确认本机加密存储是否可用，请暂勿输入密钥。';
  const image = aiProviderStatus?.providers.find(item => item.id === 'openai-image');
  const [draft, setDraft] = useState(() => ({
    endpoint: image?.endpoint ?? 'https://api.openai.com/v1',
    model: image?.modelId ?? 'gpt-image-1', apiKey: '',
  }));
  const { endpoint, model, apiKey } = draft;
  const credentials = {
    providerId: 'openai-image' as const, endpoint: endpoint.trim(),
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
  };
  const unchanged = !!image?.configured && !apiKey.trim() && endpoint.trim() === image.endpoint && model.trim() === image.modelId;
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (patch: Partial<typeof draft>): void => {
    setDraft(prev => ({ ...prev, ...patch }));
    setError(null);
    if ('endpoint' in patch || 'apiKey' in patch) setModels([]);
  };
  const loadModels = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    setModels([]);
    try {
      const ids = await actions.listAiModels(credentials);
      setModels(ids.sort((a, b) => Number(imageName.test(b)) - Number(imageName.test(a))));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setLoading(false);
    }
  };
  const save = async (clear = false): Promise<void> => {
    setSaving(true);
    try {
      const message = await actions.saveAiProviderConfig(clear ? null : { ...credentials, model: model.trim() }, models.length > 0);
      setError(message);
      if (message) return;
      onClose();
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="modal-backdrop" role="presentation" onKeyDown={e => { if (!saving && e.key === 'Escape') onClose(); }} onMouseDown={(event) => !saving && event.target === event.currentTarget && onClose()}>
      <div className="modal modal--compact" role="dialog" aria-modal="true" aria-label="AI 设置" data-testid="model-setup-dialog">
        <header className="modal-head">
          <div>
            <h3>AI 设置</h3>
            <p>用同一个图片模型生成和修改图案。本地制版无需配置。</p>
          </div>
          <button type="button" className="icon-btn" disabled={saving} onClick={onClose} aria-label="关闭">
            <Icon name="cross" />
          </button>
        </header>
        <div className="modal-body">
          <div className="creation-form model-setup-form">
            <label className="studio-field">
              <span>服务地址</span>
              <input className="input" value={endpoint} disabled={loading || saving} placeholder="https://api.openai.com/v1" onChange={e => change({ endpoint: e.target.value })} />
            </label>
            <div className="studio-field">
              <label htmlFor="ai-api-key">API Key</label>
              <input id="ai-api-key" aria-describedby="ai-key-hint" className="input" type="password" value={apiKey} disabled={insecurePage || loading || saving} autoComplete="off"
                placeholder={image?.configured && endpoint.trim() === image.endpoint ? '留空沿用此服务的密钥' : '输入服务提供的密钥'}
                onChange={e => change({ apiKey: e.target.value })} />
              <small id="ai-key-hint" className="composer-hint ai-key-hint">
                <Icon name={secure ? 'lock' : 'info'} size={15}/>{keyHint}
              </small>
            </div>
            <div className="studio-field">
              <label htmlFor="ai-model-name">图片模型</label>
              <div className="model-name-row">
                <input className="input" id="ai-model-name" value={model} disabled={saving || loading} placeholder="输入模型名或从列表中选择"
                  onChange={e => change({ model: e.target.value })} />
                <Button onClick={() => void loadModels()} disabled={insecurePage || loading || saving || !endpoint.trim()}>{loading ? '获取中…' : '获取模型'}</Button>
              </div>
              {models.length > 0 && <Select className="input select" aria-label="服务模型列表" disabled={saving}
                value={models.includes(model) ? model : ''} onChange={e => change({ model: e.target.value })}>
                <option value="" disabled>从 {models.length} 个模型中选择</option>
                {models.map(id => <option key={id} value={id}>{id}</option>)}
              </Select>}
              {models.length > 0 && model.trim() && !models.includes(model.trim()) ? (
                <small className="field-error" role="status">服务返回的列表中没有这个模型，请核对名称或从列表中选择。</small>
              ) : model.trim() && !imageName.test(model) ? <small className="composer-hint">请确认服务支持用该模型生成和修改图片。</small> : null}
            </div>
            <div className="ai-checks" role="status">
              <strong>{unchanged ? '当前配置 · 本次运行' : '获取模型可检查连接，不会生成图片'}</strong>
              <span>{models.length || (unchanged && aiVerified.models) ? '已读取模型' : '未检查列表'} · {unchanged && aiVerified.generation ? '生图已验证' : '生图待验证'} · {unchanged && aiVerified.editing ? '修图已验证' : '修图待验证'}</span>
              {aiBusy && <span>生成结束后可保存设置。</span>}
            </div>
            {error && <p role="alert" className="field-error">{error}</p>}
          </div>
        </div>
        <footer className="modal-foot">
          {browser && image?.configured && (
            <Button className="muted" variant="ghost" disabled={saving || loading || aiBusy} onClick={() => void save(true)}>清除密钥</Button>
          )}
          <Button variant="ghost" disabled={saving} onClick={onClose}>取消</Button>
          <Button variant="gold" onClick={() => void save()} disabled={insecurePage || saving || loading || aiBusy || !endpoint.trim() || !model.trim()}>
            {saving ? '保存中…' : '保存配置'}
          </Button>
        </footer>
      </div>
    </div>
  );
}
