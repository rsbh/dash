/**
 * Fixtures for widget tests and the playground: canned answers instead of
 * programs and the network, and the sample data in a widget's `fixtures/`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { staticProjectsStore, type ProjectsStore } from '../projects/store.js';
import { createNoneAdapter } from '../terminal/none.js';
import type { TerminalAdapter } from '../terminal/types.js';
import type { DataContext } from '../widgets/types.js';

/** Why a widget test may not reach the real world, and what to do instead. */
export const FIXTURE_HELP =
  'widget tests must not reach the network or run programs: answer it with fixtureContext({ … }) from src/devkit/fixtures.ts';

export type FixtureAnswers = {
  /** By command line, such as `gh pr list --json number`: stdout, or an Error to fail with. */
  exec?: Readonly<Record<string, string | Error>>;
  /** By URL: a value served as JSON, a Response, or an Error to fail with. */
  fetch?: Readonly<Record<string, unknown>>;
  env?: Readonly<Record<string, string | undefined>>;
  adapter?: TerminalAdapter;
  projects?: ProjectsStore;
};

/** A data context that answers from `answers` and throws on anything else. */
export function fixtureContext(answers: FixtureAnswers = {}): DataContext & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    exec: (command, args) => {
      const line = [command, ...args].join(' ');
      calls.push(`exec ${line}`);
      const answer = answers.exec?.[line];
      if (answer === undefined)
        return Promise.reject(new Error(`No fixture for \`${line}\`: ${FIXTURE_HELP}`));
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    fetch: (url) => {
      calls.push(`fetch ${url}`);
      if (!answers.fetch || !Object.hasOwn(answers.fetch, url)) {
        return Promise.reject(new Error(`No fixture for fetch ${url}: ${FIXTURE_HELP}`));
      }
      const answer = answers.fetch[url];
      if (answer instanceof Error) return Promise.reject(answer);
      // A fresh body every time, so a source can load again (a Response body reads once).
      return Promise.resolve(
        answer instanceof Response ? (answer.clone() as Response) : Response.json(answer),
      );
    },
    env: answers.env ?? {},
    adapter: answers.adapter ?? createNoneAdapter(),
    projects: answers.projects ?? staticProjectsStore(),
  };
}

/** One file in a widget's `fixtures/`: options to show it with and the data its source would load. */
export type WidgetFixture = {
  name: string;
  options?: Record<string, unknown>;
  /** What the data source's `load` resolves with. Omit for a widget without data. */
  data?: unknown;
};

/** The fixtures in `<folder>/fixtures/*.json`, sorted by name. */
export function readFixtures(folder: string): WidgetFixture[] {
  const dir = join(folder, 'fixtures');
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.toSorted().map((file) => {
    const name = file.replace(/\.json$/, '');
    const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${join(dir, file)} must be an object with "options" and/or "data"`);
    }
    const { options, data, ...rest } = parsed as Record<string, unknown>;
    const extra = Object.keys(rest);
    if (extra.length > 0) {
      throw new Error(
        `${join(dir, file)} has unknown keys ${extra.join(', ')}: use "options" and "data"`,
      );
    }
    if (options !== undefined && (options === null || typeof options !== 'object')) {
      throw new Error(`${join(dir, file)}: "options" must be an object`);
    }
    return { name, options: options as Record<string, unknown> | undefined, data };
  });
}
