import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = { children: ReactNode };
type State = { error: Error | null };

/** Prevent a rendering exception in one view from blanking the whole workspace. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep the raw error in the console for diagnostics; do not log project contents.
    console.error('UI error boundary:', error.message, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="error-boundary">
        <h2>界面遇到未处理错误</h2>
        <p>项目数据仍保留在内存和自动恢复草稿中。请先尝试重载界面；如问题持续，可回到工作台保存项目。</p>
        <pre>{this.state.error.message}</pre>
        <div className="button-row">
          <button type="button" className="btn btn-secondary btn-md" onClick={() => window.location.reload()}>
            重载界面
          </button>
          <button type="button" className="btn btn-ghost btn-md" onClick={() => this.setState({ error: null })}>
            返回工作区
          </button>
        </div>
      </div>
    );
  }
}
