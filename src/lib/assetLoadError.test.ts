import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { AssetLoadError, loadAsset } from './assetLoadError.ts';

describe('loadAsset', () => {
  let errorSpy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
  });

  test('returns the loaded value', async () => {
    expect(await loadAsset(async () => 7)).toBe(7);
  });

  test('wraps a failure and logs the original error', async () => {
    const cause = new TypeError('Failed to fetch dynamically imported module: /assets/x.js');
    const error = await loadAsset(() => Promise.reject(cause)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AssetLoadError);
    expect((error as AssetLoadError).cause).toBe(cause);
    expect(errorSpy).toHaveBeenCalledWith('Failed to load an app file', cause);
  });
});
