import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.js';
import { getLineUserIdOrNull, initLiff } from './lib/liff-auth.js';
import { getTrackedRedirect, withTrackingIdentity } from './lib/tracked-redirect.js';
import './index.css';

(async () => {
  // liff.init() は URL を書き換えることがあるので、呼ぶ前に読んでおく。
  const trackedRedirect = getTrackedRedirect(window.location.search, import.meta.env.VITE_API_BASE ?? '');
  try {
    await initLiff();
    if (trackedRedirect) {
      // userId が無いのは liff.login() に進んだとき。ログインの遷移に任せる。
      const lineUserId = getLineUserIdOrNull();
      if (lineUserId) window.location.replace(withTrackingIdentity(trackedRedirect, lineUserId));
      return;
    }
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </StrictMode>,
    );
  } catch (err) {
    // LIFF が不調でも飛び先（予約ページなど）には必ず着けるようにする。
    if (trackedRedirect) {
      window.location.replace(withTrackingIdentity(trackedRedirect, null));
      return;
    }
    document.getElementById('root')!.innerHTML = `
      <div style="padding: 2rem; font-family: sans-serif; color: #b91c1c;">
        <h1 style="font-size: 1.25rem; margin-bottom: 1rem;">起動できませんでした</h1>
        <p>${err instanceof Error ? err.message : String(err)}</p>
      </div>
    `;
  }
})();
