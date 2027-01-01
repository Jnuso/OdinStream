import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import AppErrorBoundary from './components/AppErrorBoundary.tsx'
import { errorTrackingEnabled, reportBrowserError, startErrorTracking } from './data/errorTracking'

import { isDemo } from './data/demoMode'
import { authStartup } from './data/auth'
import { AccountStatus } from './components/AccountLayout'

if (!isDemo) void startErrorTracking()
createRoot(document.getElementById('root')!, errorTrackingEnabled && !isDemo ? {
  onCaughtError: error => reportBrowserError(error, 'react'),
  onUncaughtError: error => reportBrowserError(error, 'react'),
} : undefined).render(
  <StrictMode>
    <AppErrorBoundary>
      <Suspense fallback={<AccountStatus waking />}>
        <App startup={authStartup} />
      </Suspense>
    </AppErrorBoundary>
  </StrictMode>,
)
