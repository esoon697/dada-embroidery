import { useState } from 'react';
import { useWorkspace } from '../state/workspace';
import { Button } from './Controls';
import { Icon } from './Icons';

export function ModelSetupDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const state = useWorkspace();
  const provider = state.aiProviderStatus?.providers.find((item) => item.id === 'openai-image');
  const [endpoint, setEndpoint] = useState(provider?.endpoint ?? 'https://api.openai.com/v1');
  const [model, setModel] = useState(provider?.modelId ?? 'gpt-image-1');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const message = await state.actions.saveAiProviderConfig({
        providerId: 'openai-image',
        endpoint: endpoint.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setError(message);
      if (message) return;
      setApiKey('');
      onClose();
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="modal-backdrop" role="presentation" onKeyDown={e => { if (!saving && e.key === 'Escape') onClose(); }} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal modal--compact" role="dialog" aria-modal="true" aria-label="配置模型" data-testid="model-setup-dialog">
        <header className="modal-head">
          <div>
            <h3>配置模型</h3>
            <p>填写图像模型服务地址、模型名和 API Key。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="cross" />
          </button>
        </header>
        <div className="modal-body">
          <div className="creation-form">
            <label className="studio-field">
              <span>服务地址</span>
              <input className="input" value={endpoint} placeholder="https://api.openai.com/v1" onChange={(event) => setEndpoint(event.target.value)} />
            </label>
            <label className="studio-field">
              <span>模型</span>
              <input className="input" value={model} placeholder="gpt-image-1" onChange={(event) => setModel(event.target.value)} />
            </label>
            <label className="studio-field">
              <span>API Key</span>
              <input className="input" type="password" value={apiKey} placeholder="留空表示沿用已保存的 Key" onChange={(event) => setApiKey(event.target.value)} />
            </label>
            {error && <p role="alert" className="field-error">{error}</p>}
          </div>
        </div>
        <footer className="modal-foot">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="gold" onClick={() => void save()} disabled={saving || !endpoint.trim() || !model.trim()}>
            {saving ? '保存中…' : '保存配置'}
          </Button>
        </footer>
      </div>
    </div>
  );
}
