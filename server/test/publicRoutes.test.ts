import { describe, expect, it } from 'vitest';
import type { RouteContext } from '../src/routes/context.js';
import { serversWithoutFog } from '../src/routes/publicRoutes.js';

type Summary = { serverId: string; online: boolean; isFoothold?: boolean };
const ctx = (summaries: Summary[], configs: Array<{ serverId: string; fogOfWar?: string }>) =>
  ({
    state: {
      getAllSummaries: () => summaries,
      getSummary: (id: string) => summaries.find((s) => s.serverId === id),
    },
    serverManager: { getConfigs: () => configs },
  }) as unknown as RouteContext;

describe('serversWithoutFog (public combat delay exemptions)', () => {
  it('keeps unclassified servers delayed until a plain mission is confirmed', () => {
    const summary: Summary = { serverId: 'new-auto', online: true };
    const c = ctx([summary], [{ serverId: 'new-auto' }]);
    expect(serversWithoutFog(c)).toEqual([]);
    summary.isFoothold = false;
    expect(serversWithoutFog(c)).toEqual(['new-auto']);
    summary.isFoothold = undefined;
    expect(serversWithoutFog(c)).toEqual([]);
  });

  it('never exempts a Foothold server on auto, and always exempts fog set off', () => {
    const c = ctx(
      [
        { serverId: 'fh', online: true, isFoothold: true },
        { serverId: 'off', online: true, isFoothold: true },
      ],
      [{ serverId: 'fh' }, { serverId: 'off', fogOfWar: 'off' }]
    );
    expect(serversWithoutFog(c)).toEqual(['off']);
  });

  it('treats servers that are not live by their setting alone', () => {
    const c = ctx([], [{ serverId: 'gone-auto' }, { serverId: 'gone-off', fogOfWar: 'off' }]);
    expect(serversWithoutFog(c)).toEqual(['gone-off']);
  });
});
