import { Component, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="mx-auto max-w-xl px-6 py-20">
        <h1 className="display text-3xl font-semibold">This page stopped working.</h1>
        <p className="mt-2 text-ink-2">An unexpected error broke the page. Reload to start again; your data on the server is unaffected.</p>
        <button type="button" className="btn btn-ink mt-4" onClick={() => window.location.reload()}>
          Reload the console
        </button>
      </div>
    );
  }
}
