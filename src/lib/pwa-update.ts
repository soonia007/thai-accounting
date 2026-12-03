import { registerSW } from 'virtual:pwa-register'

/**
 * Keep the installed/open web app on the latest deploy. Browsers only look for a new service worker
 * now and then (an iPhone home-screen app can stay on an old version for days), so check whenever
 * the app comes back to the screen and every 30 minutes; a new version takes over and reloads.
 */
export function setupPwaUpdates() {
  if (!('serviceWorker' in navigator)) return
  registerSW({
    immediate: true,
    onRegisteredSW(_url, reg) {
      if (!reg) return
      const check = () => {
        if (navigator.onLine) void reg.update().catch(() => {})
      }
      setInterval(check, 30 * 60 * 1000)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check()
      })
    },
  })
}
