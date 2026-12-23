export const APP_NAME = 'XF MIDI Viewer';
export const REPOSITORY_URL = 'https://github.com/oruponu/xf-midi-viewer';
export const ISSUES_URL = `${REPOSITORY_URL}/issues`;
export const X_URL = 'https://x.com/oruponu';

export function readAppVersion(): string | null {
  return document.querySelector<HTMLMetaElement>('meta[name="app-version"]')?.content || null;
}
