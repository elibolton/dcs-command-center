import type { WorldStateHooks } from './worldState.js';
import type { ServerLifecycleListener } from './serverManager.js';
import type { InfractionRecord } from './types.js';

type Events = Required<WorldStateHooks> & {
  lifecycle: ServerLifecycleListener;
  moderation: (record: Readonly<InfractionRecord>) => void;
};

/** Trusted, in-process consumers only. Payloads include private roster information. */
export class DomainEvents {
  private channels = new Map<keyof Events, Set<(...args: never[]) => unknown>>();
  constructor(private failed = (topic: keyof Events) => console.warn('[Events] Subscriber failed', topic)) {}

  on<K extends keyof Events>(topic: K, listener: Events[K]) {
    const listeners = this.channels.get(topic) ?? new Set();
    listeners.add(listener);
    this.channels.set(topic, listeners);
    return () => listeners.delete(listener);
  }

  emit<K extends keyof Events>(topic: K, ...args: Parameters<Events[K]>) {
    const listeners = this.channels.get(topic);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try {
        const run = listener as (...params: Parameters<Events[K]>) => unknown;
        const result = run(...args);
        if (result instanceof Promise) void result.catch(() => this.failed(topic));
      } catch { this.failed(topic); }
    }
  }

  source<K extends keyof Events>(topic: K) {
    return (...args: Parameters<Events[K]>) => this.emit(topic, ...args);
  }
}
