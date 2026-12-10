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
  it('delays a newly connected auto server until it has had time to identify as Foothold', () => {
    const c = ctx([{ serverId: 'new-auto', online: true, isFoothold: false }], [{ serverId: 'new-auto' }]);
    expect(serversWithoutFog(c, 1_000_000)).toEqual([]);
    expect(serversWithoutFog(c, 1_010_000)).toEqual([]);
    expect(serversWithoutFog(c, 1_031_000)).toEqual(['new-auto']);
  });

  it('never exempts a Foothold server on auto, and always exempts fog set off', () => {
    const c = ctx(
      [
        { serverId: 'fh', online: true, isFoothold: true },
        { serverId: 'off', online: true, isFoothold: true },
      ],
      [{ serverId: 'fh' }, { serverId: 'off', fogOfWar: 'off' }]
    );
    expect(serversWithoutFog(c, 2_000_000)).toEqual(['off']);
    expect(serversWithoutFog(c, 9_000_000)).toEqual(['off']);
  });

  it('treats servers that are not live by their setting alone', () => {
    const c = ctx([], [{ serverId: 'gone-auto' }, { serverId: 'gone-off', fogOfWar: 'off' }]);
    expect(serversWithoutFog(c)).toEqual(['gone-off']);
  });
});
