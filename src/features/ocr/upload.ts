import { supabase } from '@/lib/supabase'

/** Same limits as the `ocr-files` bucket (M17 migration). */
export const MAX_BYTES = 20 * 1024 * 1024
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  heif: 'image/heic',
  webp: 'image/webp',
}
const EXT_BY_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/heif': 'heic',
  'image/webp': 'webp',
}
export const ACCEPT = '.pdf,.jpg,.jpeg,.png,.heic,.heif,.webp,application/pdf,image/*'

export type RejectReason = 'type' | 'size' | 'empty'

/** The file's real type: browsers often leave `type` empty for HEIC, so fall back on the name. */
export function mimeOf(file: { name: string; type: string }): string | null {
  const t = file.type.toLowerCase()
  if (EXT_BY_MIME[t]) return t === 'image/heif' ? 'image/heic' : t
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXT[ext] ?? null
}

export function checkFile(file: { name: string; type: string; size: number }): RejectReason | null {
  if (!mimeOf(file)) return 'type'
  if (file.size === 0) return 'empty'
  if (file.size > MAX_BYTES) return 'size'
  return null
}

export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export interface DuplicateJob {
  id: string
  file_name: string
  status: string
  created_at: string
}
export type UploadOutcome =
  { kind: 'queued'; jobId: string } | { kind: 'duplicate'; job: DuplicateJob }

/**
 * One file → one `ocr_jobs` row, the same as every other channel: hash, skip it if the same file was
 * already sent, upload to `ocr-files/{company}/…`, then create the job, marked as read in the app
 * (the caller reads it with readAndSubmit; if it never does, a connector picks it up after 15 minutes).
 */
export async function sendToOcr(
  companyId: string,
  file: File,
  source: 'web' | 'mobile',
): Promise<UploadOutcome> {
  const mime = mimeOf(file)!
  const sha = await sha256Hex(file)
  const dup = await supabase.rpc('find_ocr_duplicate', { p_company_id: companyId, p_sha256: sha })
  if (dup.error) throw dup.error
  if (dup.data) return { kind: 'duplicate', job: dup.data as unknown as DuplicateJob }

  const path = `${companyId}/${crypto.randomUUID()}.${EXT_BY_MIME[mime]}`
  const up = await supabase.storage.from('ocr-files').upload(path, file, { contentType: mime })
  if (up.error) throw up.error
  const job = await supabase.rpc('create_ocr_job', {
    p_company_id: companyId,
    p_storage_path: path,
    p_file_name: file.name,
    p_mime: mime,
    p_size: file.size,
    p_sha256: sha,
    p_source: source,
    p_read_in_app: true,
  })
  if (job.error) {
    // the job was refused (e.g. the same file sent from another device a moment ago): tidy up
    await supabase.storage.from('ocr-files').remove([path])
    if (job.error.message === 'OCR_DUPLICATE') {
      const again = await supabase.rpc('find_ocr_duplicate', {
        p_company_id: companyId,
        p_sha256: sha,
      })
      if (again.data) return { kind: 'duplicate', job: again.data as unknown as DuplicateJob }
    }
    throw job.error
  }
  return { kind: 'queued', jobId: job.data as unknown as string }
}

/** Name for a photo taken in the app, e.g. bill-20261203-141502.jpg */
export function photoName(format: string, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `bill-${stamp}.${format === 'jpeg' ? 'jpg' : format}`
}
