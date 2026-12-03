import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { AuthProvider } from './features/auth/AuthProvider'
import { CompanyProvider } from './features/company/CompanyProvider'
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-thai'
import './i18n'
import './index.css'
import { setupNativeBackButton } from './lib/native'
import { setupPwaUpdates } from './lib/pwa-update'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1 } },
})

setupNativeBackButton()
setupPwaUpdates()

// After a deploy, an old page may ask for a code chunk that no longer exists. Reload once to get
// the new version instead of showing a blank page.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'finora-reloaded-at'
  const last = Number(sessionStorage.getItem(key) ?? 0)
  if (Date.now() - last > 30_000) {
    event.preventDefault()
    sessionStorage.setItem(key, String(Date.now()))
    window.location.reload()
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <CompanyProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </CompanyProvider>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
)
