import { CloudFog } from 'lucide-react';
import type { FogMode } from '../types';

interface FogNoticeProps {
  mode?: FogMode;
  isAdmin: boolean;
}

/** Tells viewers the map is fogged (or, for admins, that the public map is). */
export function FogNotice({ mode, isAdmin }: FogNoticeProps) {
  if (!mode || mode === 'off') return null;
  const enemy = mode === 'hide_red' ? 'Red' : 'Blue';
  const text = isAdmin
    ? `Fog of war on for the public map · you see all ${enemy.toLowerCase()} units`
    : `Fog of war · ${enemy} units appear only once detected`;
  const title = isAdmin
    ? 'Signed in as admin, so you get the full picture. Viewers who are not signed in only see enemy units their side has detected.'
    : `${enemy} units are shown once they come into radar or visual range of the other side, emit radar near its aircraft, are near a JTAC, or fire. Faded units are last-known positions.`;
  return (
    <div
      title={title}
      className={`pointer-events-auto flex max-w-full items-center gap-1.5 rounded-full px-3 py-1 text-center text-[11px] shadow-lg ring-1 backdrop-blur-md ${
        isAdmin ? 'bg-amber-950/80 text-amber-200 ring-amber-500/40' : 'bg-slate-950/85 text-slate-300 ring-slate-700'
      }`}
    >
      <CloudFog className="h-3.5 w-3.5 shrink-0" />
      {text}
    </div>
  );
}
