import { FileText, RefreshCw, ScanText, UserPlus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useCompany } from '@/features/company/CompanyProvider'
import { formatDate, formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import { IssueList } from './IssueList'
import { issueCounts, readableInApp } from './issues'
import type { OcrJob } from './queries'

const STATUS_TONE: Record<OcrJob['status'], string> = {
  queued: 'bg-muted text-muted-foreground',
  processing: 'bg-accent text-brand',
  needs_review: 'bg-warning/15 text-warning-foreground',
  done: 'bg-success/12 text-success-foreground',
  failed: 'bg-destructive/10 text-destructive-foreground',
}

export type JobAction = 'read_in_app' | 'reprocess_ocr_job' | 'create_contact_from_ocr'

/** Latest OCR jobs from every channel (web, phone, folder, API), with M19's checks and draft. */
export function RecentJobs({
  jobs,
  onAction,
  busy,
}: {
  jobs: OcrJob[]
  onAction: (fn: JobAction, job: OcrJob) => void
  busy?: boolean
}) {
  const { t, i18n } = useTranslation()
  const { current } = useCompany()
  const era = current!.date_era
  const canWork = current!.role !== 'viewer'
  return (
    <section className="space-y-2 rounded-2xl border bg-card p-5 shadow-card">
      <h2 className="font-semibold">{t('ocr.jobs.title')}</h2>
      {jobs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('ocr.jobs.empty')}</p>
      ) : (
        <ul className="divide-y text-sm">
          {jobs.map((j) => {
            const { errors, warnings } = issueCounts(j.validation)
            const newContact = j.validation?.some((x) => x.code === 'CONTACT_NEW')
            const docPath = j.document_id
              ? `/${j.direction === 'sale' ? 'sales' : 'purchases'}/${j.document_id}`
              : null
            return (
              <li key={j.id} className="space-y-2 py-3">
                <div className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_auto]">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{j.file_name}</div>
                    <div className="text-xs text-muted-foreground">
                      {t(`ocr.source.${j.source}`)} · {formatDate(j.created_at.slice(0, 10), era)}
                    </div>
                  </div>
                  <div className="col-start-1 row-start-2 min-w-0 text-xs sm:col-start-2 sm:row-start-1">
                    {j.result ? (
                      <>
                        <div>
                          {t(`ocr.docType.${j.result.document_type ?? 'other'}`)}{' '}
                          {j.result.document_number ?? ''}
                        </div>
                        <div className="truncate text-muted-foreground">
                          {j.result.seller?.name ?? ''}
                        </div>
                      </>
                    ) : j.error ? (
                      <span className="text-destructive">{j.error}</span>
                    ) : null}
                  </div>
                  <div className="col-start-2 row-span-2 row-start-1 flex flex-col items-end gap-1 sm:col-start-3 sm:row-span-1">
                    <div className="flex items-center gap-3">
                      {j.result?.total != null ? (
                        <span className="tabular-nums">
                          {formatMoney(j.result.total, i18n.language)}
                        </span>
                      ) : null}
                      <Badge variant="outline" className={cn('border-0', STATUS_TONE[j.status])}>
                        {t(`ocr.jobStatus.${j.status}`)}
                      </Badge>
                    </div>
                    {j.status === 'needs_review' ? (
                      <div className="flex gap-1.5 text-xs">
                        {errors > 0 ? (
                          <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-destructive-foreground">
                            {t('ocrCheck.errors', { count: errors })}
                          </span>
                        ) : null}
                        {warnings > 0 ? (
                          <span className="rounded-full bg-warning/15 px-2 py-0.5 text-warning-foreground">
                            {t('ocrCheck.warnings', { count: warnings })}
                          </span>
                        ) : null}
                        {errors + warnings === 0 ? (
                          <span className="rounded-full bg-success/12 px-2 py-0.5 text-success-foreground">
                            {t('ocrCheck.allGood')}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                {j.status === 'needs_review' && j.validation?.length ? (
                  <IssueList issues={j.validation} />
                ) : null}

                <div className="flex flex-wrap gap-2">
                  {docPath ? (
                    <Button asChild size="sm" variant="outline">
                      <Link to={docPath}>
                        <FileText className="size-4" />
                        {t('ocrCheck.openDraft')}
                      </Link>
                    </Button>
                  ) : null}
                  {canWork && newContact ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => onAction('create_contact_from_ocr', j)}
                    >
                      <UserPlus className="size-4" />
                      {t(j.direction === 'sale' ? 'ocrCheck.addCustomer' : 'ocrCheck.addVendor')}
                    </Button>
                  ) : null}
                  {canWork && j.status === 'needs_review' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => onAction('reprocess_ocr_job', j)}
                    >
                      <RefreshCw className="size-4" />
                      {t('ocrCheck.recheck')}
                    </Button>
                  ) : null}
                  {canWork && readableInApp(j) ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => onAction('read_in_app', j)}
                    >
                      <ScanText className="size-4" />
                      {t(j.status === 'failed' ? 'ocr.jobs.retryInApp' : 'ocr.jobs.readInApp')}
                    </Button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">{t('ocrCheck.footer')}</p>
    </section>
  )
}
