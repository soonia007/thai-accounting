import { RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useCompany } from '@/features/company/CompanyProvider'
import { formatDate, formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { OcrJob } from './queries'

const STATUS_TONE: Record<OcrJob['status'], string> = {
  queued: 'bg-muted text-muted-foreground',
  processing: 'bg-accent text-brand',
  needs_review: 'bg-warning/15 text-warning-foreground',
  done: 'bg-success/12 text-success-foreground',
  failed: 'bg-destructive/10 text-destructive-foreground',
}

/** Latest OCR jobs from every channel (web, phone, folder, API). */
export function RecentJobs({ jobs, onRetry }: { jobs: OcrJob[]; onRetry: (id: string) => void }) {
  const { t, i18n } = useTranslation()
  const era = useCompany().current!.date_era
  return (
    <section className="space-y-2 rounded-2xl border bg-card p-5 shadow-card">
      <h2 className="font-semibold">{t('ocr.jobs.title')}</h2>
      {jobs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('ocr.jobs.empty')}</p>
      ) : (
        <ul className="divide-y text-sm">
          {jobs.map((j) => (
            <li
              key={j.id}
              className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 py-2.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_auto]"
            >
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
                {j.status === 'failed' ? (
                  <Button size="sm" variant="ghost" onClick={() => onRetry(j.id)}>
                    <RotateCcw className="size-4" />
                    {t('ocr.jobs.retry')}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">{t('ocr.jobs.reviewSoon')}</p>
    </section>
  )
}
