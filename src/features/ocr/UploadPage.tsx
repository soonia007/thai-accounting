import { Capacitor } from '@capacitor/core'
import { useQueryClient } from '@tanstack/react-query'
import {
  Camera,
  CheckCircle2,
  Copy,
  FileUp,
  Images,
  Loader2,
  Share2,
  Upload,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router-dom'
import { PageHeader } from '@/components/PageHeader'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { dbErrorMessage } from '@/features/accounts/errors'
import { useCompany } from '@/features/company/CompanyProvider'
import { cn } from '@/lib/utils'
import { RecentJobs } from './RecentJobs'
import { useJobs, useOcrAction } from './queries'
import { readAndSubmit, useReadJobInApp, type ReadOutcome, type ReadStage } from './read-in-app'
import { readPwaShared, takeInbox } from './share-inbox'
import { ACCEPT, checkFile, photoName, sendToOcr, type RejectReason } from './upload'

type ItemState =
  | { s: 'waiting' }
  | { s: 'uploading' }
  | { s: 'reading'; stage: ReadStage }
  | { s: 'read'; outcome: ReadOutcome }
  | { s: 'duplicate'; when: string }
  | { s: 'rejected'; reason: RejectReason }
  | { s: 'error'; error: unknown }

interface Item {
  key: string
  file: File
  state: ItemState
}

const isNative = Capacitor.isNativePlatform()

function formatSize(bytes: number) {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * M18: send bills to OCR from the web (drag & drop, many at once, paste), the phone (camera, photo
 * album) and other apps' share sheet. Every file becomes an `ocr_jobs` row, like the folder agent's.
 */
export function UploadPage() {
  const { t, i18n } = useTranslation()
  const { current } = useCompany()
  const co = current!
  const canUpload = co.role !== 'viewer'
  const jobs = useJobs(co.id)
  const action = useOcrAction(co.id)
  const readJob = useReadJobInApp(co.id)
  const [items, setItems] = useState<Item[]>([])
  const [dragging, setDragging] = useState(false)
  const [sharedCount, setSharedCount] = useState(0)
  const [params, setParams] = useSearchParams()
  const fileInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const galleryInput = useRef<HTMLInputElement>(null)
  const qc = useQueryClient()
  const queue = useRef<Promise<void>>(Promise.resolve())

  const update = (key: string, state: ItemState) =>
    setItems((list) => list.map((it) => (it.key === key ? { ...it, state } : it)))

  const addFiles = useCallback(
    (files: File[]) => {
      if (!files.length || !canUpload) return
      const fresh: Item[] = files.map((file, i) => {
        const reason = checkFile(file)
        return {
          key: `${Date.now()}-${i}-${file.name}`,
          file,
          state: reason ? { s: 'rejected', reason } : { s: 'waiting' },
        }
      })
      setItems((list) => [...fresh, ...list])
      const source = isNative ? 'mobile' : 'web'
      // one file at a time, in the order chosen; a slow phone network is not flooded
      for (const it of fresh.filter((x) => x.state.s === 'waiting')) {
        queue.current = queue.current.then(async () => {
          update(it.key, { s: 'uploading' })
          try {
            const out = await sendToOcr(co.id, it.file, source)
            if (out.kind === 'duplicate') {
              update(it.key, {
                s: 'duplicate',
                when: new Date(out.job.created_at).toLocaleString(i18n.language),
              })
              return
            }
            // read on this device right away (no connector needed)
            update(it.key, { s: 'reading', stage: 'opening' })
            const outcome = await readAndSubmit(out.jobId, it.file, (stage) =>
              update(it.key, { s: 'reading', stage }),
            )
            update(it.key, { s: 'read', outcome })
          } catch (error) {
            update(it.key, { s: 'error', error })
          }
        })
      }
      queue.current = queue.current.then(() => qc.invalidateQueries({ queryKey: ['ocr', co.id] }))
    },
    [canUpload, co.id, i18n.language, qc],
  )

  // Files shared from other apps (share sheet): Android app inbox, or the installed web app's cache
  const sharedParam = params.get('shared')
  useEffect(() => {
    let alive = true
    void (async () => {
      const files = [...takeInbox(), ...(sharedParam ? await readPwaShared() : [])]
      if (!alive) return
      if (files.length) {
        setSharedCount(files.length)
        addFiles(files)
      }
      if (sharedParam) setParams({}, { replace: true })
    })()
    return () => {
      alive = false
    }
    // run once per share (the param changes each time)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedParam])

  // Paste a screenshot or copied file (Ctrl+V)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? [])
      if (files.length) {
        e.preventDefault()
        addFiles(files)
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addFiles])

  const fromInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    addFiles(files)
  }

  const nativePhotoToFile = async (webPath: string, format: string) => {
    const blob = await (await fetch(webPath)).blob()
    return new File([blob], photoName(format), { type: blob.type || `image/${format}` })
  }

  const takePhoto = async () => {
    if (!isNative) return cameraInput.current?.click()
    const { Camera: Cam, CameraResultType, CameraSource } = await import('@capacitor/camera')
    try {
      const p = await Cam.getPhoto({
        resultType: CameraResultType.Uri,
        source: CameraSource.Camera,
        quality: 85,
        width: 2400,
        correctOrientation: true,
      })
      if (p.webPath) addFiles([await nativePhotoToFile(p.webPath, p.format)])
    } catch {
      // cancelled
    }
  }

  const pickFromAlbum = async () => {
    if (!isNative) return galleryInput.current?.click()
    const { Camera: Cam } = await import('@capacitor/camera')
    try {
      const { photos } = await Cam.pickImages({ quality: 85, width: 2400 })
      addFiles(await Promise.all(photos.map((p) => nativePhotoToFile(p.webPath, p.format))))
    } catch {
      // cancelled
    }
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    addFiles(Array.from(e.dataTransfer.files))
  }

  const sent = items.filter(
    (i) => i.state.s === 'read' && i.state.outcome.status === 'needs_review',
  ).length
  const busy = items.some(
    (i) => i.state.s === 'waiting' || i.state.s === 'uploading' || i.state.s === 'reading',
  )

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={Upload}
        title={t('ocrUpload.title')}
        description={t('ocrUpload.subtitle')}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to="/import/ocr">{t('ocrUpload.ocrSettings')}</Link>
          </Button>
        }
      />

      {!canUpload ? (
        <Alert>
          <AlertDescription>{t('ocrUpload.viewer')}</AlertDescription>
        </Alert>
      ) : null}
      {sharedCount > 0 ? (
        <Alert>
          <Share2 className="size-4" />
          <AlertDescription>{t('ocrUpload.shared', { count: sharedCount })}</AlertDescription>
        </Alert>
      ) : null}

      {/* Drop zone + phone buttons */}
      <section
        aria-label={t('ocrUpload.drop.title')}
        onDragOver={(e) => {
          e.preventDefault()
          if (canUpload) setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={onDrop}
        className={cn(
          'flex flex-col items-center gap-4 rounded-2xl border-2 border-dashed bg-card p-6 text-center shadow-card transition-colors sm:p-10',
          dragging ? 'border-primary bg-accent' : 'border-border',
          !canUpload && 'pointer-events-none opacity-60',
        )}
      >
        <span className="flex size-14 items-center justify-center rounded-2xl bg-accent text-brand">
          <FileUp className="size-7" />
        </span>
        <div>
          <p className="text-base font-semibold">
            {dragging ? (
              t('ocrUpload.drop.release')
            ) : (
              <>
                <span className="sm:hidden">{t('ocrUpload.drop.titleMobile')}</span>
                <span className="hidden sm:inline">{t('ocrUpload.drop.title')}</span>
              </>
            )}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            <span className="sm:hidden">{t('ocrUpload.drop.hintMobile')}</span>
            <span className="hidden sm:inline">{t('ocrUpload.drop.hint')}</span>
          </p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <Button size="lg" onClick={() => void takePhoto()} disabled={!canUpload}>
            <Camera className="size-5" />
            {t('ocrUpload.camera')}
          </Button>
          <Button
            size="lg"
            variant="outline"
            onClick={() => void pickFromAlbum()}
            disabled={!canUpload}
          >
            <Images className="size-5" />
            {t('ocrUpload.gallery')}
          </Button>
          <Button
            size="lg"
            variant="outline"
            onClick={() => fileInput.current?.click()}
            disabled={!canUpload}
          >
            <Upload className="size-5" />
            {t('ocrUpload.files')}
          </Button>
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          data-testid="ocr-file-input"
          onChange={fromInput}
        />
        <input
          ref={cameraInput}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={fromInput}
        />
        <input
          ref={galleryInput}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={fromInput}
        />
        <p className="flex items-start gap-1.5 text-left text-xs text-muted-foreground">
          <Share2 className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {t('ocrUpload.shareTip')}
            {isNative ? '' : ` ${t('ocrUpload.shareTipPwa')}`}
          </span>
        </p>
      </section>

      {/* This session's files */}
      {items.length > 0 ? (
        <section className="space-y-2 rounded-2xl border bg-card p-5 shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{t('ocrUpload.list.title')}</h2>
            {!busy ? (
              <Button size="sm" variant="ghost" onClick={() => setItems([])}>
                {t('ocrUpload.list.clear')}
              </Button>
            ) : null}
          </div>
          <ul className="divide-y text-sm" aria-live="polite">
            {items.map((it) => (
              <li key={it.key} className="flex items-center gap-3 py-2">
                <StateIcon state={it.state} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{it.file.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {formatSize(it.file.size)} · <StateText state={it.state} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {sent > 0 && !busy ? (
            <p className="text-sm text-success-foreground">
              {t('ocrUpload.summary', { count: sent })}
            </p>
          ) : null}
        </section>
      ) : null}

      <RecentJobs
        jobs={jobs.data ?? []}
        busy={action.isPending || readJob.isPending}
        onAction={(fn, job) =>
          fn === 'read_in_app'
            ? readJob.mutate(job)
            : void action.mutateAsync({ fn, args: { p_job_id: job.id } }).catch(() => {})
        }
      />
      {action.error || readJob.error ? (
        <Alert variant="destructive">
          <AlertDescription>{dbErrorMessage(t, action.error ?? readJob.error)}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  )
}

function StateIcon({ state }: { state: ItemState }) {
  switch (state.s) {
    case 'waiting':
    case 'uploading':
    case 'reading':
      return <Loader2 className="size-5 shrink-0 animate-spin text-muted-foreground" />
    case 'read':
      return state.outcome.status === 'failed' ? (
        <XCircle className="size-5 shrink-0 text-destructive" />
      ) : (
        <CheckCircle2 className="size-5 shrink-0 text-success-foreground" />
      )
    case 'duplicate':
      return <Copy className="size-5 shrink-0 text-warning-foreground" />
    default:
      return <XCircle className="size-5 shrink-0 text-destructive" />
  }
}

function StateText({ state }: { state: ItemState }) {
  const { t } = useTranslation()
  switch (state.s) {
    case 'waiting':
      return <>{t('ocrUpload.state.waiting')}</>
    case 'uploading':
      return <>{t('ocrUpload.state.uploading')}</>
    case 'reading':
      return <>{t(`ocrUpload.stage.${state.stage}`)}</>
    case 'read':
      if (state.outcome.status === 'failed') {
        return (
          <span className="text-destructive">
            {t('ocrUpload.state.readFailed', {
              reason: t(`ocrUpload.readError.${state.outcome.error}`, {
                defaultValue: state.outcome.error ?? '',
              }),
            })}
          </span>
        )
      }
      return (
        <span className="text-success-foreground">
          {state.outcome.document_id
            ? t('ocrUpload.state.drafted', { count: state.outcome.issues })
            : t('ocrUpload.state.readOk')}
        </span>
      )
    case 'duplicate':
      return (
        <span className="text-warning-foreground">
          {t('ocrUpload.state.duplicate', { when: state.when })}
        </span>
      )
    case 'rejected':
      return <span className="text-destructive">{t(`ocrUpload.reject.${state.reason}`)}</span>
    case 'error':
      return <span className="text-destructive">{dbErrorMessage(t, state.error)}</span>
  }
}
