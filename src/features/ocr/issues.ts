import type { OcrIssue, OcrJob } from './queries'

/** How many M19 checks need fixing (errors) or a look (warnings); info lines are not counted. */
export function issueCounts(issues: OcrIssue[] | null | undefined) {
  const list = issues ?? []
  return {
    errors: list.filter((x) => x.severity === 'error').length,
    warnings: list.filter((x) => x.severity === 'warning').length,
  }
}

/** waiting for a connector, failed, or left half-read for 15+ minutes (the app was closed) */
export function readableInApp(j: Pick<OcrJob, 'status' | 'stale'>) {
  return j.status === 'queued' || j.status === 'failed' || j.stale
}
