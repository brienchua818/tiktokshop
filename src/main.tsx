import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import ErrorBoundary, { RootFallback } from './ui/ErrorBoundary'
import './index.css'
import { applySkin, readSkin } from './lib/skin'

// Before the first paint, so a Studio phone never flashes the Classic look.
applySkin(readSkin())

const root = document.getElementById('root')
if (!root) throw new Error('No #root element to mount into.')

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      {/* A fault in the shell itself: a Reload card instead of a white
          screen, and the queue's sender started again (29 Nov audit). */}
      <ErrorBoundary fallback={(error) => <RootFallback error={error} />}>
        <App />
      </ErrorBoundary>
    </BrowserRouter>
  </StrictMode>,
)
