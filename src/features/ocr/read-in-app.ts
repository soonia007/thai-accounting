import { useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import type { ReadStage } from './engine'

export type { ReadStage }
export interface ReadOutcome {
  status: 'needs_review' | 'failed'
  document_id: string | null
  issues: number
  error?: string
}

/**
 * Read a bill on this device (pdfstruct port, see ./engine) and send the result for its job.
 * A file that cannot be read marks the job failed with the reason; a network/database error throws.
 */
export async function readAndSubmit(
  jobId: string,
  file: File,
  onStage?: (s: ReadStage) => void,
): Promise<ReadOutcome> {
  const { readDocument } = await import('./engine')
  let payload: { p_raw: unknown; p_result: unknown; p_error: string | null }
  try {
    const { result, raw } = await readDocument(file, onStage)
    payload = { p_raw: raw, p_result: result, p_error: null }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    payload = { p_raw: null, p_result: null, p_error: msg || 'READ_FAILED' }
  }
  const { data, error } = await supabase.rpc('submit_ocr_result', {
    p_job_id: jobId,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    p_raw: payload.p_raw as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    p_result: payload.p_result as any,
    p_error: payload.p_error as string,
  })
  if (error) throw error
  const r = data as unknown as ReadOutcome
  return { ...r, error: payload.p_error ?? undefined }
}

/** Read again in the app: a file still waiting for a connector, or one that failed. */
export function useReadJobInApp(companyId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (job: {
      id: string
      storage_path: string
      file_name: string
      mime_type: string | null
    }) => {
      const start = await supabase.rpc('start_ocr_in_app', { p_job_id: job.id })
      if (start.error) throw start.error
      const dl = await supabase.storage.from('ocr-files').download(job.storage_path)
      if (dl.error) throw dl.error
      const file = new File([dl.data], job.file_name, { type: job.mime_type || dl.data.type })
      return readAndSubmit(job.id, file)
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['ocr', companyId] }),
  })
}
