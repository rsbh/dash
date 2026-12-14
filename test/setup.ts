/**
 * Loaded before every test file (bunfig.toml [test] preload). Widget tests
 * must not reach the network or run programs: the global fetch and the real
 * widget data context are replaced by ones that fail with how to use a
 * fixture instead. Tests that need a process (the CLI, the terminal adapters)
 * start it themselves; widgets only reach programs through their context.
 */
import { mock } from 'bun:test';
import { FIXTURE_HELP, fixtureContext } from '../src/devkit/fixtures.js';
import type { ProjectsStore } from '../src/projects/store.js';
import type { TerminalAdapter } from '../src/terminal/types.js';

const noFetch = (input: unknown) =>
  Promise.reject(new Error(`fetch ${String(input)} in a test: ${FIXTURE_HELP}`));
globalThis.fetch = noFetch as unknown as typeof fetch;

// Opening links and copying start programs: tests pass their own WidgetSystem.
await mock.module('../src/system/system.ts', () => ({
  createSystem: () => ({
    openUrl: (url: string) =>
      Promise.reject(new Error(`open ${url} in a test: pass a fake system to App`)),
    copy: () => Promise.reject(new Error('copy in a test: pass a fake system to App')),
  }),
}));

await mock.module('../src/widgets/context.ts', () => ({
  createDataContext: (
    adapter: TerminalAdapter,
    env: Record<string, string | undefined>,
    projects?: ProjectsStore,
  ) => fixtureContext({ adapter, env, projects }),
}));
