/* FINORA (M18): receive files from the phone's share sheet when the web app is installed.
 * Loaded into the generated service worker with workbox `importScripts`. The manifest's share_target
 * posts the files to /share-target; they are kept in the `finora-share` cache and the upload page
 * (/import/upload?shared=1) picks them up. */
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'POST' || url.pathname !== '/share-target') return
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData()
        const cache = await caches.open('finora-share')
        let i = 0
        for (const file of form.getAll('files')) {
          if (typeof file === 'string') continue
          await cache.put(
            `/shared/${Date.now()}-${i++}`,
            new Response(file, {
              headers: {
                'content-type': file.type || 'application/octet-stream',
                'x-file-name': encodeURIComponent(file.name || 'shared'),
              },
            }),
          )
        }
      } catch (e) {
        console.error('share-target', e)
      }
      return Response.redirect('/import/upload?shared=1', 303)
    })(),
  )
})
