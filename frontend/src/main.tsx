import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import AppErrorBoundary from './components/AppErrorBoundary.tsx'
import { errorTrackingEnabled, reportBrowserError, startErrorTracking } from './data/errorTracking'
import { cachedCatalog, canPrefetchCatalog } from './data/catalogCache'

void startErrorTracking()
const { pathname, search, hash } = window.location
if (pathname === '/' && !search && (!hash || hash === '#/home') && canPrefetchCatalog()) {
  void cachedCatalog('/api/catalog/trending').catch(() => {})
}
createRoot(document.getElementById('root')!, errorTrackingEnabled ? {
  onCaughtError: error => reportBrowserError(error, 'react'),
  onUncaughtError: error => reportBrowserError(error, 'react'),
} : undefined).render(
  <StrictMode>
    <AppErrorBoundary><App /></AppErrorBoundary>
  </StrictMode>,
)
