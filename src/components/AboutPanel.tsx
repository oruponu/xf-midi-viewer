import { APP_NAME, ISSUES_URL, readAppVersion, REPOSITORY_URL, X_URL } from '../lib/appInfo.ts';

export function AboutPanel() {
  const version = readAppVersion();
  return (
    <>
      <section className="settings-section">
        <h3>このアプリについて</h3>
        <div className="settings-card">
          <div className="settings-info">
            <p>
              <span className="settings-app-name">{APP_NAME}</span>
              {version !== null && (
                <>
                  {' '}
                  <span className="settings-app-version">{version}</span>
                </>
              )}
            </p>
            <p>個人が開発しているアプリで、ヤマハ株式会社とは関係ありません</p>
            <p>
              <a href={REPOSITORY_URL} target="_blank" rel="noreferrer">
                ソースコード（GitHub）
              </a>
            </p>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h3>不具合の報告・ご意見</h3>
        <div className="settings-card">
          <div className="settings-info">
            <p>
              <a href={ISSUES_URL} target="_blank" rel="noreferrer">
                GitHub Issues
              </a>
              {' / '}
              <a href={X_URL} target="_blank" rel="noreferrer">
                X（@oruponu）
              </a>
            </p>
          </div>
        </div>
        <p className="settings-section-desc">
          曲のファイルは添付せず、アプリのバージョンと端末・ブラウザの種類をお知らせください
        </p>
      </section>

      <section className="settings-section">
        <h3>データの取り扱い</h3>
        <div className="settings-card">
          <ul className="settings-info-list">
            <li>開いたファイルはブラウザ内で読み込み、サーバーには送信しません</li>
            <li>
              設定、フォルダーから取り込んだ曲、読み込んだ SoundFont は、このブラウザ内に保存します
            </li>
            <li>
              アクセス解析に Cloudflare Web Analytics を使用していますが、Cookie
              は使用せず、曲名やファイル名も送信しません
            </li>
            <li>フォントを Google Fonts から読み込むため、Google のサーバーに接続します</li>
          </ul>
        </div>
      </section>

      <section className="settings-section">
        <h3>ライセンス</h3>
        <div className="settings-card">
          <ul className="settings-info-list">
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
              <a href="https://github.com/googlefonts/robotomono" target="_blank" rel="noreferrer">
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
    </>
  );
}
