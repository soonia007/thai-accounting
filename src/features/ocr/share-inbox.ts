import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

/**
 * Files other apps shared to FINORA through the system share sheet.
 * - Installed web app (PWA, Android Chrome): the service worker (`public/share-target.js`) keeps the
 *   files in the `finora-share` cache and opens /import/upload?shared=1.
 * - Android app: the in-project `ShareReceiver` plugin (android/…/ShareReceiverPlugin.java) copies them
 *   to the app's cache folder.
 */
export const SHARE_CACHE = 'finora-share'

interface SharedFile {
  name: string
  mimeType: string | null
  path: string
}
interface ShareReceiverPlugin {
  takeSharedFiles(): Promise<{ files: SharedFile[] }>
  addListener(event: 'shared', cb: () => void): Promise<PluginListenerHandle>
}
const ShareReceiver = registerPlugin<ShareReceiverPlugin>('ShareReceiver')

let inbox: File[] = []

/** Files waiting for the upload page; reading them empties the inbox. */
export function takeInbox(): File[] {
  const files = inbox
  inbox = []
  return files
}

export async function readPwaShared(): Promise<File[]> {
  if (typeof caches === 'undefined') return []
  const cache = await caches.open(SHARE_CACHE)
  const files: File[] = []
  for (const req of await cache.keys()) {
    const res = await cache.match(req)
    if (res) {
      const blob = await res.blob()
      const name = decodeURIComponent(res.headers.get('x-file-name') ?? 'shared')
      files.push(new File([blob], name, { type: blob.type }))
    }
    await cache.delete(req)
  }
  return files
}

async function readNativeShared(): Promise<File[]> {
  const { files } = await ShareReceiver.takeSharedFiles()
  return Promise.all(
    files.map(async (f) => {
      const blob = await (await fetch(Capacitor.convertFileSrc(f.path))).blob()
      return new File([blob], f.name, { type: f.mimeType ?? blob.type })
    }),
  )
}

/**
 * Android app: whenever files are shared to FINORA (cold start or while open), put them in the inbox
 * and call `onFiles` so the app can open the upload page.
 */
export function listenNativeShare(onFiles: () => void): () => void {
  if (Capacitor.getPlatform() !== 'android') return () => {}
  const pull = async () => {
    try {
      const files = await readNativeShared()
      if (files.length) {
        inbox.push(...files)
        onFiles()
      }
    } catch {
      // plugin missing in an older build: nothing to receive
    }
  }
  void pull()
  const handle = ShareReceiver.addListener('shared', () => void pull())
  return () => void handle.then((h) => h.remove())
}
