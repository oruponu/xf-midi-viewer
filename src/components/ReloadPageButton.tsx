export function ReloadPageButton({ className }: { className: string }) {
  return (
    <button type="button" className={className} onClick={() => window.location.reload()}>
      ページを再読み込み
    </button>
  );
}
