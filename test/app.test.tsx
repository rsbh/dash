import { afterEach, describe, expect, test } from 'bun:test';
import { render, cleanup } from 'ink-testing-library';
import { useEffect } from 'react';
import { App } from '../src/app.js';

afterEach(() => cleanup());

const tick = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Renders the app next to a probe that records when the tree unmounts. */
function renderApp() {
  const state = { unmounted: false };
  function Probe() {
    useEffect(
      () => () => {
        state.unmounted = true;
      },
      [],
    );
    return null;
  }
  const instance = render(
    <>
      <App version="0.1.0" />
      <Probe />
    </>,
  );
  return { ...instance, state };
}

describe('App', () => {
  test('renders header, body and footer in that order', () => {
    const frame = renderApp().lastFrame() ?? '';
    const header = frame.indexOf('dash');
    const body = frame.indexOf('Welcome to dash');
    const footer = frame.indexOf('quit');
    expect(header).toBeGreaterThanOrEqual(0);
    expect(body).toBeGreaterThan(header);
    expect(footer).toBeGreaterThan(body);
  });

  test('header shows the app name and version', () => {
    const firstLines = (renderApp().lastFrame() ?? '').split('\n').slice(0, 2).join('\n');
    expect(firstLines).toContain('dash');
    expect(firstLines).toContain('0.1.0');
  });

  test('footer shows q as the quit key', () => {
    const lines = (renderApp().lastFrame() ?? '').trimEnd().split('\n');
    expect(lines.at(-1)).toMatch(/q\s+quit/);
  });

  test('q exits the app', async () => {
    const app = renderApp();
    await tick();
    app.stdin.write('q');
    await tick();
    expect(app.state.unmounted).toBe(true);
  });

  test('Esc exits the app', async () => {
    const app = renderApp();
    await tick();
    app.stdin.write('\u001B');
    await tick();
    expect(app.state.unmounted).toBe(true);
  });

  test('an unbound key changes nothing and keeps the app running', async () => {
    const app = renderApp();
    await tick();
    const before = app.lastFrame();
    app.stdin.write('x');
    await tick();
    expect(app.lastFrame()).toBe(before);
    expect(app.state.unmounted).toBe(false);
  });
});
