import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Library } from '../hooks/useLibrary.ts';
import type { BuiltinSynth, MidiPlayer } from '../hooks/useMidiPlayer.ts';
import type { Settings } from '../hooks/useSettings.ts';
import { BUILTIN_OUTPUT_ID } from '../lib/player/outputSelection.ts';
import { BUNDLED_SOUND_BANK } from '../lib/synth/soundBank.ts';
import { tabIndexForKey } from '../lib/tabNavigation.ts';
import { CloseIcon } from './CloseIcon.tsx';
import { LibraryFolderButton } from './LibraryFolderButton.tsx';
import { ReloadPageButton } from './ReloadPageButton.tsx';

type SettingsTabId = 'view' | 'playback' | 'library' | 'about';

const SETTINGS_TABS: { id: SettingsTabId; label: string }[] = [
  { id: 'view', label: '表示' },
  { id: 'playback', label: '再生' },
  { id: 'library', label: '曲の一覧' },
  { id: 'about', label: '情報' },
];

const SETTINGS_PANEL_ID = 'settings-panel';

function settingsTabId(id: SettingsTabId): string {
  return `settings-tab-${id}`;
}

export type PlayerOutputProps = Pick<
  MidiPlayer,
  | 'midiAccessState'
  | 'playerError'
  | 'midiOutputs'
  | 'selectedOutputId'
  | 'isPlaying'
  | 'builtin'
  | 'requestMidiAccess'
  | 'selectOutput'
>;

export function SettingsDialog({
  open,
  settings,
  onChange,
  player,
  library,
  onClose,
}: {
  open: boolean;
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  player: PlayerOutputProps;
  library: Library;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTabId>('view');

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const handler = () => onClose();
    el.addEventListener('close', handler);
    return () => el.removeEventListener('close', handler);
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      aria-labelledby="settings-dialog-title"
    >
      <div className="settings-dialog-inner">
        <header className="settings-dialog-header">
          <h2 id="settings-dialog-title">設定</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="閉じる">
            <CloseIcon />
          </button>
        </header>
        <SettingsTabs activeTab={activeTab} onChange={setActiveTab} />
        <div
          key={activeTab}
          id={SETTINGS_PANEL_ID}
          className="settings-dialog-body"
          role="tabpanel"
          aria-labelledby={settingsTabId(activeTab)}
        >
          {activeTab === 'view' && (
            <>
              <section className="settings-section">
                <h3>自動スクロール</h3>
                <div className="settings-card">
                  <ToggleRow
                    label="リードシート"
                    checked={settings.autoScrollLeadSheet}
                    onChange={(v) => onChange({ autoScrollLeadSheet: v })}
                  />
                  <ToggleRow
                    label="歌詞"
                    checked={settings.autoScrollLyrics}
                    onChange={(v) => onChange({ autoScrollLyrics: v })}
                  />
                </div>
                <p className="settings-section-desc">
                  再生位置に合わせてビューを自動でスクロールします
                </p>
              </section>

              <section className="settings-section">
                <h3>リードシート</h3>
                <div className="settings-card">
                  <ToggleRow
                    label="コードをディグリーネームで表示"
                    checked={settings.chordDegrees}
                    onChange={(v) => onChange({ chordDegrees: v })}
                  />
                </div>
              </section>

              <section className="settings-section">
                <h3>譜面</h3>
                <div className="settings-card">
                  <ToggleRow
                    label="ページ単位で表示"
                    checked={settings.scorePaged}
                    onChange={(v) => onChange({ scorePaged: v })}
                  />
                </div>
                <p className="settings-section-desc">
                  再生位置に合わせて流さずにページごとに切り替えます
                </p>
              </section>

              <section className="settings-section">
                <h3>カラオケビュー</h3>
                <div className="settings-card">
                  <ToggleRow
                    label="音程バー"
                    checked={settings.showPitchBar}
                    onChange={(v) => onChange({ showPitchBar: v })}
                  />
                </div>
              </section>
            </>
          )}

          {activeTab === 'playback' && (
            <>
              <section className="settings-section">
                <h3>出力</h3>
                <div className="settings-card">
                  <OutputControl player={player} />
                </div>
                <p className="settings-section-desc">再生に使う音源を選択します</p>
              </section>

              <section className="settings-section">
                <h3>移調</h3>
                <div className="settings-card">
                  <ToggleRow
                    label="キーを C / Am に固定"
                    checked={settings.fixKeyToC}
                    onChange={(v) => onChange({ fixKeyToC: v })}
                  />
                </div>
                <p className="settings-section-desc">
                  転調のたびに C または Am に移調して再生します
                </p>
              </section>
            </>
          )}

          {activeTab === 'library' && (
            <section className="settings-section">
              <h3>フォルダ</h3>
              <div className="settings-card">
                <div className="settings-midi">
                  <p className="settings-midi-status">
                    選択中のフォルダ: {library.folderName ?? '未選択'}
                  </p>
                  <div className="settings-midi-row">
                    <LibraryFolderButton
                      library={library}
                      mode="replace"
                      className="midi-request-button"
                    >
                      {library.folderName === null ? 'フォルダを選択' : 'フォルダを変更'}
                    </LibraryFolderButton>
                    {library.sourceKind === 'folder' && (
                      <button
                        className="midi-request-button"
                        type="button"
                        onClick={library.rereadAll}
                      >
                        全曲を読み直す
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <p className="settings-section-desc">曲の一覧に使うフォルダを選択します</p>
              {library.sourceKind === 'folder' && (
                <p className="settings-section-desc">
                  同じ名前のまま中身が変わった曲があるときに使います
                </p>
              )}
            </section>
          )}

          {activeTab === 'about' && (
            <section className="settings-section">
              <h3>ライセンス</h3>
              <div className="settings-card">
                <ul className="settings-license-list">
                  <li>
                    <a
                      href={`${import.meta.env.BASE_URL}third-party-licenses.txt`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      使用しているライブラリのライセンス
                    </a>
                  </li>
                  <li>
                    内蔵音源 GeneralUser GS（S. Christian Collins）:{' '}
                    <a
                      href="https://schristiancollins.com/generaluser.php"
                      target="_blank"
                      rel="noreferrer"
                    >
                      配布サイト
                    </a>
                    {' / '}
                    <a
                      href={`${import.meta.env.BASE_URL}soundfonts/GeneralUser-GS-LICENSE.txt`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      ライセンス
                    </a>
                  </li>
                  <li>
                    フォント Roboto Mono（The Roboto Mono Project Authors）:{' '}
                    <a
                      href="https://github.com/googlefonts/robotomono"
                      target="_blank"
                      rel="noreferrer"
                    >
                      配布サイト
                    </a>
                    {' / '}
                    <a
                      href={`${import.meta.env.BASE_URL}fonts/RobotoMono-OFL.txt`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      ライセンス
                    </a>
                  </li>
                </ul>
              </div>
            </section>
          )}
        </div>
      </div>
    </dialog>
  );
}

function SettingsTabs({
  activeTab,
  onChange,
}: {
  activeTab: SettingsTabId;
  onChange: (id: SettingsTabId) => void;
}) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const current = SETTINGS_TABS.findIndex((tab) => tab.id === activeTab);
    const next = tabIndexForKey(e.key, current, SETTINGS_TABS.length);
    if (next === null) return;
    e.preventDefault();
    onChange(SETTINGS_TABS[next]!.id);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="settings-tabs" role="tablist" aria-label="設定の分類" onKeyDown={onKeyDown}>
      {SETTINGS_TABS.map((tab, i) => {
        const selected = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            id={settingsTabId(tab.id)}
            className="settings-tab"
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={SETTINGS_PANEL_ID}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
          >
            <span className="settings-tab-label">{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="settings-toggle-row">
      <span className="settings-toggle-label">{label}</span>
      <input
        type="checkbox"
        role="switch"
        className="settings-switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

function OutputControl({ player }: { player: PlayerOutputProps }) {
  const { builtin } = player;
  const canRequestMidi =
    player.midiAccessState !== 'ready' && player.midiAccessState !== 'unsupported';
  return (
    <div className="settings-midi">
      <div className="settings-midi-row">
        <select
          aria-label="出力先"
          className="midi-output-select"
          value={player.selectedOutputId}
          disabled={player.isPlaying}
          onChange={(e) => player.selectOutput(e.currentTarget.value)}
        >
          {player.selectedOutputId === '' && (
            <option value="" disabled>
              未接続
            </option>
          )}
          <option value={BUILTIN_OUTPUT_ID} disabled={builtin.status === 'unsupported'}>
            内蔵音源（{(builtin.soundBank ?? BUNDLED_SOUND_BANK).name}）
          </option>
          {player.midiOutputs.map((output) => (
            <option key={output.id} value={output.id}>
              {formatOutputName(output)}
            </option>
          ))}
        </select>
        {canRequestMidi && (
          <button
            className="midi-request-button"
            type="button"
            disabled={player.midiAccessState === 'requesting'}
            onClick={() => void player.requestMidiAccess()}
          >
            {player.midiAccessState === 'requesting' ? '確認中' : 'MIDI許可'}
          </button>
        )}
        {player.selectedOutputId === BUILTIN_OUTPUT_ID &&
          builtin.status === 'error' &&
          (builtin.assetLoadFailed ? (
            <ReloadPageButton className="midi-request-button" />
          ) : (
            <button className="midi-request-button" type="button" onClick={builtin.retry}>
              再読み込み
            </button>
          ))}
      </div>
      <p className="settings-midi-status">{outputStatusText(player)}</p>
      {player.selectedOutputId === BUILTIN_OUTPUT_ID && builtin.status === 'ready' && (
        <SoundBankControl builtin={builtin} disabled={player.isPlaying || builtin.isBusy} />
      )}
    </div>
  );
}

function outputStatusText(player: PlayerOutputProps): string {
  if (player.playerError) return player.playerError;
  const { builtin } = player;
  if (player.selectedOutputId === BUILTIN_OUTPUT_ID) {
    switch (builtin.status) {
      case 'unsupported':
      case 'error':
        return builtin.error ?? '内蔵音源を使用できません';
      case 'idle':
      case 'loading':
        return '音源を読み込み中';
      case 'ready':
        return '内蔵音源を使用中';
    }
  }
  if (player.selectedOutputId !== '') return '接続済み';
  if (builtin.status === 'unsupported' && builtin.error) return builtin.error;
  return player.midiAccessState === 'denied' ? 'MIDI権限なし' : '未接続';
}

function SoundBankControl({ builtin, disabled }: { builtin: BuiltinSynth; disabled: boolean }) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const current = builtin.soundBank ?? BUNDLED_SOUND_BANK;
  const next = builtin.nextSoundBank;
  const showNext = next.name !== current.name || next.bundled !== current.bundled;
  return (
    <div className="settings-midi">
      <p className="settings-midi-status">使用中の SoundFont: {current.name}</p>
      {showNext && <p className="settings-midi-status">次回読み込む SoundFont: {next.name}</p>}
      <div className="settings-midi-row">
        <input
          ref={inputRef}
          type="file"
          accept=".sf2,.sf3,.dls"
          hidden
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) void builtin.loadUserSoundBank(file);
          }}
        />
        <button
          className="midi-request-button"
          type="button"
          disabled={disabled}
          onClick={() => {
            builtin.unlockAudio();
            inputRef.current?.click();
          }}
        >
          読み込み
        </button>
        <button
          className="midi-request-button"
          type="button"
          disabled={disabled || (current.bundled && next.bundled)}
          onClick={() => void builtin.resetSoundBank()}
        >
          標準に戻す
        </button>
      </div>
      {builtin.isBusy && <p className="settings-midi-status">読み込み中</p>}
      {builtin.notice && (
        <p className="settings-midi-status" role="status">
          {builtin.notice}
        </p>
      )}
      <p className="settings-midi-status">スマホでは大きな SoundFont は避けてください</p>
    </div>
  );
}

function formatOutputName(output: { name: string; manufacturer: string }): string {
  return output.manufacturer ? `${output.manufacturer} ${output.name}` : output.name;
}
