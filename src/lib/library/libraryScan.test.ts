import { describe, expect, spyOn, test } from 'bun:test';
import { importSongs, scanFolder } from './libraryScan.ts';

function smfBytes(): ArrayBuffer {
  return new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4,
    0x00, 0xff, 0x2f, 0x00,
  ]).buffer;
}

describe('scanFolder', () => {
  test('reads cloud files sequentially and saves only metadata in batches', async () => {
    const names = ['a.mid', 'b.mid', 'c.mid', 'd.mid'];
    const writes: string[][] = [];
    let active = 0;
    let peak = 0;
    await scanFolder({
      names,
      known: new Set(),
      readFile: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active -= 1;
        return smfBytes();
      },
      onRemoved: async () => {},
      save: async (infos) => void writes.push(infos.map((s) => s.fileName)),
      onAdded: () => {},
      isCancelled: () => false,
    });

    expect(peak).toBe(1);
    expect(writes).toEqual([['a.mid'], ['b.mid', 'c.mid', 'd.mid']]);
  });

  test('publishes progress after a slow read even when the batch is not full', async () => {
    const now = spyOn(performance, 'now').mockReturnValue(0);
    const writes: string[][] = [];
    try {
      await scanFolder({
        names: ['a.mid', 'b.mid', 'c.mid', 'd.mid'],
        known: new Set(),
        readFile: async (name) => {
          if (name === 'c.mid') now.mockReturnValue(120);
          return smfBytes();
        },
        onRemoved: async () => {},
        save: async (infos) => void writes.push(infos.map((s) => s.fileName)),
        onAdded: () => {},
        isCancelled: () => false,
      });
    } finally {
      now.mockRestore();
    }

    expect(writes).toEqual([['a.mid'], ['b.mid', 'c.mid'], ['d.mid']]);
  });

  test('stops at the first folder metadata write that fails on its own', async () => {
    const added: string[] = [];
    const task = scanFolder({
      names: ['a.mid', 'b.mid', 'c.mid', 'd.mid'],
      known: new Set(),
      readFile: async () => smfBytes(),
      onRemoved: async () => {},
      save: async (infos) => {
        if (infos.some((s) => s.fileName === 'c.mid')) throw new Error('write failed');
      },
      onAdded: (infos) => added.push(...infos.map((s) => s.fileName)),
      isCancelled: () => false,
    });

    await expect(task).rejects.toThrow('write failed');
    expect(added).toEqual(['a.mid', 'b.mid']);
  });

  test('reads only new names and reports removed ones', async () => {
    const read: string[] = [];
    const added: string[] = [];
    const removed: string[][] = [];
    const result = await scanFolder({
      names: ['a.mid', 'c.mid'],
      known: new Set(['a.mid', 'b.mid']),
      readFile: async (name) => {
        read.push(name);
        return smfBytes();
      },
      onRemoved: async (names) => void removed.push(names),
      save: async () => {},
      onAdded: (infos) => added.push(...infos.map((info) => info.fileName)),
      isCancelled: () => false,
    });

    expect(read).toEqual(['c.mid']);
    expect(added).toEqual(['c.mid']);
    expect(removed).toEqual([['b.mid']]);
    expect(result).toEqual({ failed: [] });
  });

  test('continues past files that cannot be read', async () => {
    const added: string[] = [];
    const result = await scanFolder({
      names: ['a.mid', 'b.mid'],
      known: new Set(),
      readFile: async (name) => {
        if (name === 'a.mid') throw new Error('gone');
        return smfBytes();
      },
      onRemoved: async () => {},
      save: async () => {},
      onAdded: (infos) => added.push(...infos.map((info) => info.fileName)),
      isCancelled: () => false,
    });

    expect(added).toEqual(['b.mid']);
    expect(result).toEqual({ failed: ['a.mid'] });
  });

  test('stops when cancelled', async () => {
    let cancelled = false;
    const added: string[] = [];
    await scanFolder({
      names: ['a.mid', 'b.mid'],
      known: new Set(),
      readFile: async () => smfBytes(),
      onRemoved: async () => {},
      save: async () => {},
      onAdded: (infos) => {
        added.push(...infos.map((info) => info.fileName));
        cancelled = true;
      },
      isCancelled: () => cancelled,
    });

    expect(added).toEqual(['a.mid']);
  });

  test('does not add a song whose read finishes after cancellation', async () => {
    let cancelled = false;
    const added: string[] = [];
    await scanFolder({
      names: ['a.mid'],
      known: new Set(),
      readFile: async () => {
        cancelled = true;
        return smfBytes();
      },
      onRemoved: async () => {},
      save: async () => {},
      onAdded: (infos) => added.push(...infos.map((info) => info.fileName)),
      isCancelled: () => cancelled,
    });

    expect(added).toEqual([]);
  });
});

describe('importSongs', () => {
  const midi = (name: string) => new File([smfBytes()], name);

  for (const count of [100, 500, 1000]) {
    test(`batches ${count} songs and flushes the tail before a trailing duplicate`, async () => {
      const files = Array.from({ length: count }, (_, i) => midi(i + '.mid'));
      const writes: number[] = [];
      const added: string[] = [];
      const result = await importSongs({
        files: [...files, midi('10.mid')],
        known: new Map(),
        save: async (songs) => void writes.push(songs.length),
        onAdded: (songs) => added.push(...songs.map((s) => s.info.fileName)),
        isCancelled: () => false,
      });

      expect(writes[0]).toBe(1);
      expect(Math.max(...writes)).toBeLessThanOrEqual(32);
      expect(writes.length).toBeLessThan(count / 4);
      expect(added).toEqual(files.map((f) => f.name));
      expect(result).toEqual({ added: count, failed: [], quotaExceeded: false, skipped: [] });
    });
  }

  test('commits pending data before reading an oversized file', async () => {
    const large = new File([new Uint8Array(512 * 1024 + 1)], 'large.mid');
    const read = large.arrayBuffer.bind(large);
    const events: string[] = [];
    large.arrayBuffer = () => {
      events.push('read large');
      return read();
    };
    await importSongs({
      files: [midi('a.mid'), midi('b.mid'), large, midi('c.mid')],
      known: new Map(),
      save: async (songs) => void events.push(songs.map((s) => s.info.fileName).join(',')),
      onAdded: () => {},
      isCancelled: () => false,
    });

    expect(events).toEqual(['a.mid', 'b.mid', 'read large', 'large.mid', 'c.mid']);
  });

  test('recovers the prefix of an aborted batch without retrying past the quota', async () => {
    const attempts: string[][] = [];
    const added: string[] = [];
    const result = await importSongs({
      files: ['a.mid', 'b.mid', 'c.mid', 'd.mid'].map(midi),
      known: new Map(),
      save: async (songs) => {
        const names = songs.map((s) => s.info.fileName);
        attempts.push(names);
        if (names.includes('c.mid')) throw new DOMException('full', 'QuotaExceededError');
      },
      onAdded: (songs) => added.push(...songs.map((s) => s.info.fileName)),
      isCancelled: () => false,
    });

    expect(attempts).toEqual([['a.mid'], ['b.mid', 'c.mid', 'd.mid'], ['b.mid'], ['c.mid']]);
    expect(added).toEqual(['a.mid', 'b.mid']);
    expect(result).toEqual({ added: 2, failed: [], quotaExceeded: true, skipped: [] });
  });

  test('retains the order of write and read errors when retrying a batch', async () => {
    const unreadable = midi('e.mid');
    unreadable.arrayBuffer = async () => {
      throw new Error('gone');
    };
    const added: string[] = [];
    const result = await importSongs({
      files: [
        midi('a.mid'),
        midi('b.mid'),
        midi('c.mid'),
        midi('d.mid'),
        unreadable,
        midi('f.mid'),
      ],
      known: new Map(),
      save: async (songs) => {
        if (songs.some((s) => s.info.fileName === 'c.mid')) throw new Error('write failed');
      },
      onAdded: (songs) => added.push(...songs.map((s) => s.info.fileName)),
      isCancelled: () => false,
    });

    expect(added).toEqual(['a.mid', 'b.mid', 'd.mid', 'f.mid']);
    expect(result.failed).toEqual(['c.mid', 'e.mid']);
  });

  test('drops a pending batch when cancelled while the next file is being read', async () => {
    let cancelled = false;
    const saved: string[] = [];
    const file = midi('c.mid');
    file.arrayBuffer = async () => {
      cancelled = true;
      return smfBytes();
    };
    await importSongs({
      files: [midi('a.mid'), midi('b.mid'), file, midi('d.mid')],
      known: new Map(),
      save: async (songs) => void saved.push(...songs.map((s) => s.info.fileName)),
      onAdded: () => {},
      isCancelled: () => cancelled,
    });
    expect(saved).toEqual(['a.mid']);
  });

  test('does not retry an aborted batch after cancellation', async () => {
    let cancelled = false;
    const writes: number[] = [];
    const result = await importSongs({
      files: [midi('a.mid'), midi('b.mid'), midi('c.mid')],
      known: new Map(),
      save: async (songs) => {
        writes.push(songs.length);
        if (songs.length > 1) {
          cancelled = true;
          throw new Error('cancelled');
        }
      },
      onAdded: () => {},
      isCancelled: () => cancelled,
    });
    expect(writes).toEqual([1, 2]);
    expect(result).toEqual({ added: 1, failed: [], quotaExceeded: false, skipped: [] });
  });

  test('skips known and duplicate names', async () => {
    const saved: string[] = [];
    const result = await importSongs({
      files: [midi('a.mid'), midi('b.mid'), midi('b.mid')],
      known: new Map([['a.mid', 26]]),
      save: async (songs) => void saved.push(...songs.map((s) => s.info.fileName)),
      onAdded: () => {},
      isCancelled: () => false,
    });

    expect(saved).toEqual(['b.mid']);
    expect(result).toEqual({ added: 1, failed: [], quotaExceeded: false, skipped: [] });
  });

  test('stops at a quota error and keeps the saved songs', async () => {
    const added: string[] = [];
    const result = await importSongs({
      files: [midi('a.mid'), midi('b.mid'), midi('c.mid')],
      known: new Map(),
      save: async (songs) => {
        if (songs.some((s) => s.info.fileName === 'b.mid')) {
          throw new DOMException('full', 'QuotaExceededError');
        }
      },
      onAdded: (songs) => added.push(...songs.map((s) => s.info.fileName)),
      isCancelled: () => false,
    });

    expect(added).toEqual(['a.mid']);
    expect(result).toEqual({ added: 1, failed: [], quotaExceeded: true, skipped: [] });
  });

  test('records files that cannot be saved for other reasons and continues', async () => {
    const result = await importSongs({
      files: [midi('a.mid'), midi('b.mid')],
      known: new Map(),
      save: async (songs) => {
        if (songs.some((s) => s.info.fileName === 'a.mid')) throw new Error('write failed');
      },
      onAdded: () => {},
      isCancelled: () => false,
    });

    expect(result).toEqual({ added: 1, failed: ['a.mid'], quotaExceeded: false, skipped: [] });
  });

  test('does not save a song whose read finishes after cancellation', async () => {
    let cancelled = false;
    const saved: string[] = [];
    const file = midi('a.mid');
    const read = file.arrayBuffer.bind(file);
    file.arrayBuffer = async () => {
      cancelled = true;
      return read();
    };
    await importSongs({
      files: [file],
      known: new Map(),
      save: async (songs) => void saved.push(...songs.map((s) => s.info.fileName)),
      onAdded: () => {},
      isCancelled: () => cancelled,
    });

    expect(saved).toEqual([]);
  });

  test('skips the same name and size silently', async () => {
    const saved: string[] = [];
    const result = await importSongs({
      files: [midi('a.mid')],
      known: new Map([['a.mid', 26]]),
      save: async (songs) => void saved.push(...songs.map((s) => s.info.fileName)),
      onAdded: () => {},
      isCancelled: () => false,
    });

    expect(saved).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  test('reports the same name with a different size as skipped', async () => {
    const saved: string[] = [];
    const result = await importSongs({
      files: [midi('a.mid'), midi('b.mid')],
      known: new Map([['a.mid', 30]]),
      save: async (songs) => void saved.push(...songs.map((s) => s.info.fileName)),
      onAdded: () => {},
      isCancelled: () => false,
    });

    expect(saved).toEqual(['b.mid']);
    expect(result).toEqual({ added: 1, failed: [], quotaExceeded: false, skipped: ['a.mid'] });
  });

  test('skips silently when the listed song has no size', async () => {
    const result = await importSongs({
      files: [midi('a.mid')],
      known: new Map([['a.mid', undefined]]),
      save: async () => {},
      onAdded: () => {},
      isCancelled: () => false,
    });

    expect(result).toEqual({ added: 0, failed: [], quotaExceeded: false, skipped: [] });
  });
});
