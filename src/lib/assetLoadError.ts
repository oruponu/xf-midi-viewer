export const ASSET_LOAD_HINT =
  'アプリが更新されたか、通信が切断された可能性があります。通信できることを確認して、ページを再読み込みしてください。';

export class AssetLoadError extends Error {}

export async function loadAsset<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    console.error('Failed to load an app file', error);
    throw new AssetLoadError('Failed to load an app file', { cause: error });
  }
}
