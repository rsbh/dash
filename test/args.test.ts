import { describe, expect, test } from 'bun:test';
import { parseArgs } from '../src/args.js';

describe('parseArgs', () => {
  test('no args runs the TUI', () => {
    expect(parseArgs([])).toEqual({ kind: 'run' });
  });

  test('--help and -h ask for help', () => {
    expect(parseArgs(['--help'])).toEqual({ kind: 'help' });
    expect(parseArgs(['-h'])).toEqual({ kind: 'help' });
  });

  test('--version asks for the version', () => {
    expect(parseArgs(['--version'])).toEqual({ kind: 'version' });
  });

  test('--help wins over --version in any order', () => {
    expect(parseArgs(['--version', '--help'])).toEqual({ kind: 'help' });
    expect(parseArgs(['--help', '--version'])).toEqual({ kind: 'help' });
  });

  test('unknown flag is an error naming the flag', () => {
    const result = parseArgs(['--nope']);
    expect(result.kind).toBe('error');
    expect(result.kind === 'error' && result.message).toContain('--nope');
  });

  test('unexpected positional argument is an error', () => {
    const result = parseArgs(['foo']);
    expect(result.kind).toBe('error');
    expect(result.kind === 'error' && result.message).toContain('foo');
  });
});
