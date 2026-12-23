import type { OcrIssue } from './queries'

/** How many M19 checks need fixing (errors) or a look (warnings); info lines are not counted. */
export function issueCounts(issues: OcrIssue[] | null | undefined) {
  const list = issues ?? []
  return {
    errors: list.filter((x) => x.severity === 'error').length,
    warnings: list.filter((x) => x.severity === 'warning').length,
  }
}
