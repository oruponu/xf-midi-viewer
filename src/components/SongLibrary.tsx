import { useEffect, useMemo, useRef, useState } from 'react';
import type { Library, LibraryNotice } from '../hooks/useLibrary.ts';
import type { SongInfo } from '../lib/library/songInfo.ts';
import { filterSongs } from '../lib/library/songSearch.ts';
import { vocalTypeBadge } from '../lib/library/vocalType.ts';
import { CloseIcon } from './CloseIcon.tsx';
import { LibraryFolderButton } from './LibraryFolderButton.tsx';

const NOTICE_NAME_LIMIT = 3;

export function SongLibraryHead({ library }: { library: Library }) {
  return (
    <div className="song-library-head">
      <div className="song-library-title">
        {library.folderName === null ? (
          <span className="song-library-folder">曲の一覧</span>
        ) : (
          <>
            <span className="song-library-folder">{library.folderName}</span>
            <span className="song-library-count">{library.songs.length} 曲</span>
          </>
        )}
      </div>
      {library.sourceKind === 'folder' && (
        <button
          type="button"
          className="icon-button"
          title="再読み込み"
          aria-label="再読み込み"
          onClick={() => library.refresh()}
        >
          <RefreshIcon />
        </button>
      )}
      {library.sourceKind === 'stored' && (
        <LibraryFolderButton library={library} mode="add" className="song-library-button">
          曲を追加
        </LibraryFolderButton>
      )}
    </div>
  );
}

export function SongLibrary({
  library,
  currentFileName,
  onSelect,
  showHead = true,
}: {
  library: Library;
  currentFileName: string | null;
  onSelect: (fileName: string) => void;
  showHead?: boolean;
}) {
  const [query, setQuery] = useState('');
  const songs = useMemo(() => filterSongs(library.songs, query), [library.songs, query]);
  const currentRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: 'center' });
  }, []);

  if (library.status === 'empty') {
    return (
      <div className="song-library">
        {showHead && <SongLibraryHead library={library} />}
        <SongLibraryNotice library={library} />
        <FolderPrompt library={library} />
      </div>
    );
  }

  return (
    <div className="song-library">
      <div className="song-library-top">
        {showHead && <SongLibraryHead library={library} />}
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            searchRef.current?.blur();
          }}
        >
          <input
            ref={searchRef}
            type="search"
            className="song-library-search"
            placeholder="曲名・アーティストで検索"
            aria-label="曲名・アーティストで検索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </form>
      </div>
      {library.progress && (
        <p className="muted song-library-progress">
          曲の情報を読み込み中（{library.progress.done} / {library.progress.total}）
        </p>
      )}
      <SongLibraryNotice library={library} />
      {songs.length > 0 ? (
        <ul className="song-library-list">
          {songs.map((song) => {
            const isCurrent = song.fileName === currentFileName;
            return (
              <li key={song.fileName}>
                <button
                  type="button"
                  className="song-library-song"
                  aria-current={isCurrent ? 'true' : undefined}
                  ref={isCurrent ? currentRef : undefined}
                  onClick={() => onSelect(song.fileName)}
                >
                  <span className="song-library-song-title">{song.title}</span>
                  <SongMeta song={song} />
                  <VocalBadge song={song} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        library.progress === null && <NoSongs library={library} query={query} />
      )}
    </div>
  );
}

function FolderPrompt({ library }: { library: Library }) {
  return (
    <div className="song-library-prompt">
      <p className="song-library-prompt-headline">フォルダーから曲を探す</p>
      <p className="song-library-prompt-description">
        <span>フォルダーを選択すると、</span>
        <span>曲名やアーティストで検索できます。</span>
      </p>
      <LibraryFolderButton library={library} mode="replace" className="song-library-prompt-button">
        フォルダーを選択
      </LibraryFolderButton>
      <p className="song-library-prompt-note">
        サブフォルダーの曲は対象外です。
        <br />
        ファイルはサーバーに送信しません。
      </p>
    </div>
  );
}

function NoSongs({ library, query }: { library: Library; query: string }) {
  if (library.songs.length > 0) {
    return <p className="muted song-library-empty">「{query.trim()}」に一致する曲はありません</p>;
  }
  if (!library.folderEmpty && !library.needsPermission) return null;
  return (
    <div className="song-library-empty">
      <p className="muted">
        {library.folderEmpty
          ? 'フォルダーの直下に MIDI ファイルがありません'
          : '再読み込みを押すとフォルダーの曲を確認します'}
      </p>
      <LibraryFolderButton library={library} mode="replace" className="song-library-button">
        フォルダーを変更
      </LibraryFolderButton>
    </div>
  );
}

function SongMeta({ song }: { song: SongInfo }) {
  if (song.performer === undefined && song.year === undefined) return null;
  return (
    <span className="song-library-song-meta">
      {song.performer !== undefined && (
        <span className="song-library-song-performer">{song.performer}</span>
      )}
      {song.year !== undefined && <span>{song.year}</span>}
    </span>
  );
}

function VocalBadge({ song }: { song: SongInfo }) {
  const badge = vocalTypeBadge(song.vocalType);
  if (badge === null) return null;
  return (
    <span className={`song-library-vocal song-library-vocal--${badge.tone}`}>{badge.label}</span>
  );
}

export function SongLibraryNotice({ library }: { library: Library }) {
  if (!library.notice) return null;
  return (
    <section className="song-library-notice" role="status">
      <div className="song-library-notice-message">
        <NoticeMessage notice={library.notice} />
      </div>
      <button
        type="button"
        className="icon-button song-library-notice-close"
        title="閉じる"
        aria-label="閉じる"
        onClick={library.dismissNotice}
      >
        <CloseIcon />
      </button>
    </section>
  );
}

function NamedSongs({ prefix, fileNames }: { prefix: string; fileNames: string[] }) {
  const names = fileNames.slice(0, NOTICE_NAME_LIMIT).join('、');
  const more = fileNames.length > NOTICE_NAME_LIMIT ? ' ほか' : '';
  return (
    <>
      {prefix}（{fileNames.length} 曲）: {names}
      {more}
    </>
  );
}

function NoticeMessage({ notice }: { notice: LibraryNotice }) {
  switch (notice.kind) {
    case 'readFailed':
      return <NamedSongs prefix="読み込めなかった曲があります" fileNames={notice.fileNames} />;
    case 'duplicateSkipped':
      return (
        <NamedSongs
          prefix="同じ名前の曲がすでにあるため、追加しなかった曲があります"
          fileNames={notice.fileNames}
        />
      );
    case 'quotaExceeded':
      return <>保存できる容量が足りないため、取り込みを途中で止めました。</>;
    case 'outdated':
      return <>一覧の曲の情報が古い可能性があります。設定の「全曲を読み直す」で最新にできます。</>;
    case 'missing':
      return <>「{notice.fileNames[0]}」が見つかりませんでした。一覧から削除しました。</>;
    case 'noSongs':
      return <>選択したフォルダーの直下に MIDI ファイルがありませんでした。</>;
    case 'loadFailed':
      return <>前回の曲の一覧を読み込めませんでした。</>;
    case 'switchFailed':
      return <>フォルダーを切り替えられませんでした。</>;
    case 'folderUnavailable':
      return `フォルダー「${notice.fileNames[0]}」を開けませんでした。移動や削除をしていないか確認してください。`;
    case 'saveFailed':
      return <>曲の情報を保存できませんでした。</>;
    case 'failed':
      return <>曲の一覧の操作に失敗しました。</>;
  }
}

function RefreshIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </svg>
  );
}
