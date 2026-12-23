import { AlertCircle, AlertTriangle, Info } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatMoney } from '@/lib/format'
import type { OcrIssue } from './queries'

const ORDER = { error: 0, warning: 1, info: 2 } as const

/** M19 checks in plain words, most serious first. LOW_CONFIDENCE fields are grouped in one line. */
export function IssueList({ issues }: { issues: OcrIssue[] }) {
  const { t, i18n } = useTranslation()
  const money = (v: unknown) =>
    typeof v === 'number' ? formatMoney(v, i18n.language) : String(v ?? '')
  const field = (f?: string) => {
    if (!f) return ''
    const base = f.replace(/\[\d+\]$/, '')
    return t(`ocrCheck.fields.${base}`, { defaultValue: f })
  }
  const unsure = issues.filter((x) => x.code === 'LOW_CONFIDENCE')
  const defaults = issues.filter((x) => x.code === 'ACCOUNT_DEFAULT')
  const rest = issues
    .filter((x) => x.code !== 'LOW_CONFIDENCE' && x.code !== 'ACCOUNT_DEFAULT')
    .sort((a, b) => ORDER[a.severity] - ORDER[b.severity])

  const line = (x: OcrIssue) => {
    const d = (x.detail ?? {}) as Record<string, unknown>
    const values =
      typeof x.detail === 'object' && x.detail !== null
        ? Object.fromEntries(
            Object.entries(d).map(([k, v]) => [k, typeof v === 'number' ? money(v) : v]),
          )
        : { value: x.detail }
    return t(`ocrCheck.codes.${x.code}`, {
      ...values,
      field: field(x.field),
      defaultValue: x.code,
    })
  }

  return (
    <ul className="space-y-1 rounded-xl bg-muted/50 p-3 text-xs">
      {rest.map((x, i) => (
        <li key={`${x.code}-${i}`} className="flex gap-2">
          <Icon severity={x.severity} />
          <span>{line(x)}</span>
        </li>
      ))}
      {defaults.length ? (
        <li className="flex gap-2">
          <Icon severity="warning" />
          <span>{t('ocrCheck.codes.ACCOUNT_DEFAULT', { count: defaults.length })}</span>
        </li>
      ) : null}
      {unsure.length ? (
        <li className="flex gap-2">
          <Icon severity="warning" />
          <span>
            {t('ocrCheck.codes.LOW_CONFIDENCE', {
              fields: unsure.map((x) => field(x.field)).join(', '),
            })}
          </span>
        </li>
      ) : null}
    </ul>
  )
}

function Icon({ severity }: { severity: OcrIssue['severity'] }) {
  if (severity === 'error')
    return <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
  if (severity === 'warning')
    return <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" />
  return <Info className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
}
