import { describe, expect, test } from 'bun:test';
import { copyCommand, isWebUrl, openCommand } from '../src/system/commands.js';

describe('opening links and copying', () => {
  test('macOS uses open and pbcopy', () => {
    expect(openCommand('https://github.com/a/b/pull/1', 'darwin')).toEqual({
      bin: 'open',
      args: ['https://github.com/a/b/pull/1'],
    });
    expect(copyCommand('darwin')).toEqual({ bin: 'pbcopy', args: [] });
  });

  test('Linux uses xdg-open and xclip', () => {
    expect(openCommand('https://x.dev', 'linux')).toEqual({
      bin: 'xdg-open',
      args: ['https://x.dev'],
    });
    expect(copyCommand('linux')).toEqual({ bin: 'xclip', args: ['-selection', 'clipboard'] });
  });

  test('other platforms say they are not supported', () => {
    expect(() => openCommand('https://x.dev', 'win32')).toThrow('not supported on win32');
    expect(() => copyCommand('win32')).toThrow('not supported on win32');
  });

  test('only http(s) links open', () => {
    expect(isWebUrl('https://github.com')).toBe(true);
    expect(isWebUrl('http://localhost:3000')).toBe(true);
    expect(isWebUrl('file:///etc/passwd')).toBe(false);
    expect(isWebUrl('-a Calculator')).toBe(false);
  });
});
