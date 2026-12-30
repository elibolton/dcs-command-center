import { Component, Suspense, useEffect, type ReactNode } from 'react';
import type { AppView } from '../types';

const retryKey = 'dcs:chunk-reload';

export function claimReload(error: unknown, edited: boolean, storage: Storage, view: AppView): boolean {
  if (edited || !/dynamically imported module|importing a module script|loading (?:css )?chunk|module script failed|preload css|chunkloaderror/i.test(String(error))) return false;
  try {
    if (storage.getItem(retryKey) === view) return false;
    storage.setItem(retryKey, view);
    return true;
  } catch { return false; }
}

function reload(view: AppView) {
  const url = new URL(location.href);
  if (view === 'map') url.searchParams.delete('view');
  else url.searchParams.set('view', view);
  history.replaceState(history.state, '', url);
  location.reload();
}

export function recoverView(view: AppView, error: unknown, edited: boolean) {
  try {
    if (navigator.onLine && claimReload(error, edited, window.sessionStorage, view)) reload(view);
  } catch { /* Storage or navigation can be restricted. Leave the manual action available. */ }
}

export function ReloadNotice({ view, edited, dismiss }: { view: AppView; edited: boolean; dismiss?: () => void }) {
  return (
    <div role="alert" className="fixed inset-x-3 top-[calc(var(--hud-top)+1rem)] z-[200] mx-auto max-w-lg rounded-lg border border-amber-500/50 bg-slate-900 p-4 text-sm text-slate-100 shadow-xl">
      <strong>Couldn’t open {view}.</strong> The app may have updated or lost its connection.
      {edited && <p className="mt-2 text-amber-200">Save or copy your edits before reloading.</p>}
      <div className="mt-3 flex gap-3">
        <button className="rounded bg-sky-400 px-3 py-1.5 font-semibold text-slate-950" onClick={() => {
          if (!edited || window.confirm('Reload and discard any unsaved edits?')) reload(view);
        }}>Reload</button>
        {dismiss && <button className="px-2" onClick={dismiss}>Stay here</button>}
      </div>
    </div>
  );
}

// Clear the retry marker only after the requested lazy view actually mounts.
function Loaded({ view }: { view: AppView }) {
  useEffect(() => {
    try {
      if (sessionStorage.getItem(retryKey) === view) sessionStorage.removeItem(retryKey);
    } catch { /* No automatic reload if storage is unavailable. */ }
  }, [view]);
  return null;
}

export class ViewBoundary extends Component<{ view: AppView; edited: () => boolean; loading: ReactNode; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { recoverView(this.props.view, error, this.props.edited()); }
  render() {
    return this.state.failed
      ? <ReloadNotice view={this.props.view} edited={this.props.edited()} />
      : <Suspense fallback={this.props.loading}>{this.props.children}<Loaded view={this.props.view} /></Suspense>;
  }
}
