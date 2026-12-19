import { describe, expect, test } from 'bun:test';
import { parseChecksums, renderFormula } from '../scripts/homebrew-formula.js';

const sum = (n: number) => String(n).repeat(64);
const checksums = [
  `${sum(1)}  dash-darwin-arm64.tar.gz`,
  `${sum(2)}  dash-darwin-x64.tar.gz`,
  `${sum(3)}  dash-linux-x64.tar.gz`,
  `${sum(4)}  dash-linux-arm64.tar.gz`,
  '',
].join('\n');

describe('homebrew formula', () => {
  test('fills in each URL and its checksum; the version comes from the URL', async () => {
    const formula = await renderFormula({ version: 'v0.2.0', checksums });
    // brew audit rejects a version line that the URL already gives.
    expect(formula).not.toMatch(/^\s*version /m);
    expect(formula).toContain(
      'url "https://github.com/rsbh/dash/releases/download/v0.2.0/dash-darwin-arm64.tar.gz"\n      sha256 "' +
        sum(1),
    );
    expect(formula).toContain(`dash-linux-arm64.tar.gz"\n      sha256 "${sum(4)}"`);
    expect(formula).toContain('conflicts_with "dash-shell"');
    expect(formula).not.toContain('{{');
  });

  test('a base URL replaces GitHub (for a test release)', async () => {
    const formula = await renderFormula({
      version: '0.2.0',
      checksums,
      base: 'http://127.0.0.1:8765/v0.2.0/',
    });
    expect(formula).toContain('url "http://127.0.0.1:8765/v0.2.0/dash-linux-x64.tar.gz"');
  });

  test('refuses a release missing a target', async () => {
    const partial = checksums.replace(/^.*linux-arm64.*$/m, '');
    expect(renderFormula({ version: '0.2.0', checksums: partial })).rejects.toThrow(
      'no dash-linux-arm64.tar.gz',
    );
  });

  test('reads binary-mode lines (sha256sum -b) too', () => {
    expect(parseChecksums(`${sum(5)} *dash-linux-x64.tar.gz\n`).get('dash-linux-x64.tar.gz')).toBe(
      sum(5),
    );
  });
});
