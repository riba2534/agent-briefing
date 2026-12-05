import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { SessionProvider } from './session';
import { ToastProvider } from './ui/toast';
import { AppStatus } from './ui/AppStatus';
import { startViewportObserver } from './ui/viewport';
import { startNetworkMonitor } from './ui/network';
import { captureInstallPrompt } from './pwa/install-prompt';
import { startServiceWorker } from './pwa/register';
import { startBadgeSync } from './pwa/badge';
import { App } from './App';
import './styles/base.css';

// 早于 React 渲染：beforeinstallprompt 可能在页面加载后很快就到
startViewportObserver();
startNetworkMonitor();
captureInstallPrompt();
startServiceWorker();
startBadgeSync();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <ToastProvider>
          <App />
          <AppStatus />
        </ToastProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
