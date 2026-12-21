import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { ReloadPageButton } from './components/ReloadPageButton.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary
      fallback={(error) => (
        <main className="app">
          <section className="error" role="alert">
            <strong>問題が発生しました:</strong> {error.message}
            <br />
            <ReloadPageButton className="file-select-button" />
          </section>
        </main>
      )}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
