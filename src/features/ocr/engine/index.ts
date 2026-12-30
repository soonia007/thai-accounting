/**
 * In-app reading of bills (M18+): the same job pdfstruct does on the desktop, in the browser / phone.
 * PDF with a text layer → pdf.js; scans and photos → Tesseract (Thai + English), all on the device.
 */
import { makePage } from './layout'
import { toContract, type OcrContract } from './mapping'
import { pdfPageWords, OCR_CHAR_THRESHOLD } from './pdf'
import { applySpec, THAI_DOCUMENTS } from './spec'
import type { Page, Word } from './types'

export const ENGINE_VERSION = '1.0.0'
const MAX_PAGES = 5
const MAX_SIDE = 2400

export type ReadStage = 'opening' | 'text' | 'ocr-loading' | 'ocr' | 'fields'

type TesseractWorker = Awaited<ReturnType<(typeof import('tesseract.js'))['createWorker']>>
let workerPromise: Promise<TesseractWorker> | null = null

async function ocrWorker(): Promise<TesseractWorker> {
  workerPromise ??= (async () => {
    const { createWorker, OEM } = await import('tesseract.js')
    const base = `${import.meta.env.BASE_URL}ocr`
    return createWorker(['tha', 'eng'], OEM.LSTM_ONLY, {
      workerPath: `${base}/worker.min.js`,
      corePath: base,
      langPath: `${base}/lang`,
      gzip: true,
    })
  })()
  try {
    return await workerPromise
  } catch (e) {
    workerPromise = null
    throw e
  }
}

/** Free the OCR engine's memory (it is created again when needed). */
export async function releaseOcr() {
  const w = workerPromise
  workerPromise = null
  if (w) await (await w).terminate().catch(() => {})
}

async function ocrCanvas(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Word[]> {
  const worker = await ocrWorker()
  const { data } = await worker.recognize(canvas as HTMLCanvasElement, {}, { blocks: true })
  const words: Word[] = []
  for (const b of data.blocks ?? []) {
    for (const p of b.paragraphs) {
      for (const l of p.lines) {
        for (const w of l.words) {
          const text = w.text.trim()
          if (!text) continue
          const { x0, x1, y0, y1 } = w.bbox
          words.push({
            text,
            x0,
            x1,
            top: y0,
            bottom: y1,
            size: y1 - y0,
            conf: Math.max(0, w.confidence) / 100,
          })
        }
      }
    }
  }
  return words
}

function canvasFor(w: number, h: number) {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  return { canvas, scale, ctx: canvas.getContext('2d')! }
}

async function imageWords(file: Blob): Promise<Word[]> {
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('IMAGE_UNREADABLE')
  }
  const { canvas, ctx } = canvasFor(bmp.width, bmp.height)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  bmp.close()
  return ocrCanvas(canvas)
}

async function sha256Hex(data: ArrayBuffer) {
  const d = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('')
}

export interface ReadResult {
  result: OcrContract
  raw: {
    engine: string
    version: string
    pages: { number: number; ocr: boolean; text: string }[]
    fields: unknown
  }
}

/** Read one bill (PDF or photo) into the FINORA OCR contract v1. */
export async function readDocument(
  file: File,
  onStage: (s: ReadStage) => void = () => {},
): Promise<ReadResult> {
  onStage('opening')
  const data = await file.arrayBuffer()
  const sha = await sha256Hex(data)
  const pages: Page[] = []
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
  let ocrUsed = false
  let pageCount: number | null = 1

  if (isPdf) {
    const pdfjs = await import('pdfjs-dist')
    const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    const task = pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) })
    const doc = await task.promise
    pageCount = doc.numPages
    try {
      for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
        onStage('text')
        const { words, chars } = await pdfPageWords(doc, n)
        if (chars >= OCR_CHAR_THRESHOLD) {
          pages.push(makePage(n, words, false))
          continue
        }
        // a scan: draw the page and read it with OCR
        onStage(workerPromise ? 'ocr' : 'ocr-loading')
        const page = await doc.getPage(n)
        const vp1 = page.getViewport({ scale: 1 })
        const scale = Math.min(3, MAX_SIDE / Math.max(vp1.width, vp1.height))
        const vp = page.getViewport({ scale })
        const { canvas, ctx } = canvasFor(vp.width, vp.height)
        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise
        await ocrWorker()
        onStage('ocr')
        pages.push(makePage(n, await ocrCanvas(canvas), true))
        ocrUsed = true
      }
    } finally {
      void task.destroy()
    }
  } else {
    onStage(workerPromise ? 'ocr' : 'ocr-loading')
    await ocrWorker()
    onStage('ocr')
    pages.push(makePage(1, await imageWords(file), true))
    ocrUsed = true
  }

  onStage('fields')
  const spec = applySpec(pages, THAI_DOCUMENTS)
  const result = toContract(
    spec,
    { name: file.name, sha256: sha, pages: pageCount },
    { version: ENGINE_VERSION, ocrUsed },
  )
  return {
    result,
    raw: {
      engine: 'pdfstruct-ts',
      version: ENGINE_VERSION,
      pages: pages.map((p) => ({ number: p.number, ocr: p.ocr, text: p.text.slice(0, 20000) })),
      fields: spec.details,
    },
  }
}

export { applySpec, THAI_DOCUMENTS, makePage, toContract }
