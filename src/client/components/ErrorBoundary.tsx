import { Component, type ReactNode } from 'react';
import { AlertOctagon } from 'lucide-react';
import { Empty } from './ui';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error('[ui] render error', error);
  }
  render() {
    if (this.state.error)
      return (
        <div className="panel">
          <Empty title="Something went wrong on this page" icon={<AlertOctagon size={20} />} action={<button className="btn" onClick={() => location.reload()}>Reload</button>}>
            {this.state.error.message}
          </Empty>
        </div>
      );
    return this.props.children;
  }
}
