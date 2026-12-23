import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appVersionPlugin, formatAppVersion, readHeadVersion } from './app-version.ts';

describe('formatAppVersion', () => {
  test('formats the commit date and short hash', () => {
    expect(formatAppVersion('2026-12-22 e85c677\n')).toBe('2026-12-22 (e85c677)');
  });

  test.each(['', 'e85c677', 'gpg: Good signature\n2026-12-22 e85c677\n'])(
    'rejects unexpected output %j',
    (log) => {
      expect(formatAppVersion(log)).toBeNull();
    },
  );
});

describe('readHeadVersion', () => {
  test('reads the current commit', () => {
    expect(readHeadVersion(process.cwd())).toMatch(/^\d{4}-\d{2}-\d{2} \([0-9a-f]{7,}\)$/);
  });

  test('returns null when git cannot read a commit', () => {
    expect(readHeadVersion(join(tmpdir(), 'xf-midi-viewer-missing'))).toBeNull();
  });
});

describe('appVersionPlugin', () => {
  const tagsFor = (version: string | null) => {
    const hook = appVersionPlugin(() => version).transformIndexHtml as () => unknown;
    return hook();
  };

  test('adds a meta tag to the head', () => {
    expect(tagsFor('2026-12-22 (e85c677)')).toEqual([
      {
        tag: 'meta',
        attrs: { name: 'app-version', content: '2026-12-22 (e85c677)' },
        injectTo: 'head',
      },
    ]);
  });

  test('adds nothing without a version', () => {
    expect(tagsFor(null)).toEqual([]);
  });
});
