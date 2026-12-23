import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

export function formatAppVersion(log: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2}) ([0-9a-f]{7,})$/.exec(log.trimEnd());
  return match ? `${match[1]} (${match[2]})` : null;
}

export function readHeadVersion(cwd: string): string | null {
  try {
    const log = execFileSync('git', ['log', '-1', '--abbrev=7', '--format=%cs %h'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return formatAppVersion(log);
  } catch {
    return null;
  }
}

// In the JS bundle, a per-commit value would rename the entry and every chunk importing it.
export function appVersionPlugin(
  readVersion: () => string | null = () => readHeadVersion(process.cwd()),
): Plugin {
  return {
    name: 'app-version',
    transformIndexHtml() {
      const version = readVersion();
      if (version === null) return [];
      return [{ tag: 'meta', attrs: { name: 'app-version', content: version }, injectTo: 'head' }];
    },
  };
}
