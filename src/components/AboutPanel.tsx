export function AboutPanel() {
  return (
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
  );
}
