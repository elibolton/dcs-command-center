import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';

interface AdminLoginProps {
  /** First run: no password is set yet, so the one-time setup code is asked for instead */
  setupCodeRequired: boolean;
  password: string;
  onPasswordChange: (v: string) => void;
  error: string;
  onSubmit: () => void;
}

export function AdminLogin({ setupCodeRequired, password, onPasswordChange, error, onSubmit }: AdminLoginProps) {
  const [staff,enable] = useState(false);
  useEffect(()=>{ void fetch('/api/staff/status').then(r=>r.json()).then(d=>enable(d.enabled===true)).catch(()=>{}); },[]);
  return (
    <div className="absolute inset-0 top-(--hud-top) z-20 flex items-center justify-center bg-slate-950/96 p-4">
      <div className="w-full max-w-sm rounded-lg border border-slate-700 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-slate-100">
          <Lock className="h-4 w-4 text-sky-400" />
          Admin Command Login
        </div>
        {setupCodeRequired ? (
          <p className="mt-1 text-xs text-slate-400">
            First run: enter the one-time setup code from{' '}
            <code className="text-slate-300">data\setup-code.txt</code> on the Command Center host (also printed in its
            console), then finish Setup and choose an admin password.
          </p>
        ) : (
          <p className="mt-1 text-xs text-slate-400">
            Enter your configured <code className="text-slate-300">ADMIN_PASSWORD</code> to unlock server controls.
          </p>
        )}
        <input
          type="password"
          value={password}
          onChange={(e) => onPasswordChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onSubmit()}
          placeholder={setupCodeRequired ? 'Setup code' : 'Admin password'}
          className="mt-4 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
        />
        {error && <div className="mt-2 text-xs text-red-400">{error}</div>}
        <button
          onClick={() => onSubmit()}
          className="mt-4 w-full rounded bg-sky-500 py-2 text-xs font-bold uppercase tracking-wider text-slate-950 hover:bg-sky-400"
        >
          Unlock Console
        </button>
        {staff && <a href="/?staff" className="mt-4 block text-center text-sm text-sky-300">Staff sign-in with Discord</a>}
      </div>
    </div>
  );
}
