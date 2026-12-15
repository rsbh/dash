import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../src/app.js';
import { memorySource, noTerminal, testTypes, twoByTwo } from './fixtures/widgets.js';

afterEach(() => cleanup());

const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

function renderWith(config: string, checkForUpdate: () => Promise<string | undefined>) {
  const instance = render(
    <App
      terminal={noTerminal}
      version="0.3.0"
      source={memorySource(config).source}
      widgetTypes={testTypes}
      monochrome
      checkForUpdate={checkForUpdate}
    />,
  );
  return () => instance.lastFrame() ?? '';
}

describe('update hint', () => {
  test('a newer release shows at the end of the footer', async () => {
    let asked = 0;
    const frame = renderWith(twoByTwo, async () => {
      asked++;
      return '0.4.0 available: npm i -g @rsbh/dash';
    });
    await tick();
    const footer = frame().split('\n').at(-1)!;
    expect(footer).toContain('q quit');
    expect(footer).toContain('0.4.0 available: npm i -g @rsbh/dash');
    expect(asked).toBe(1);
  });

  test('no newer release: no hint', async () => {
    const frame = renderWith(twoByTwo, async () => undefined);
    await tick();
    expect(frame()).not.toContain('available');
  });

  test('updates.check: false never asks', async () => {
    let asked = 0;
    const frame = renderWith(`updates: { check: false }\n${twoByTwo}`, async () => {
      asked++;
      return '0.4.0 available: npm i -g @rsbh/dash';
    });
    await tick();
    expect(asked).toBe(0);
    expect(frame()).not.toContain('available');
  });

  test('a failed check shows nothing', async () => {
    const frame = renderWith(twoByTwo, () => Promise.reject(new Error('offline')));
    await tick();
    expect(frame()).not.toContain('available');
    expect(frame()).not.toContain('offline');
  });
});
