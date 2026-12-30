import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Word } from './types'

/** Fewer characters than this on a page means a scan or photo: read it with OCR instead. */
export const OCR_CHAR_THRESHOLD = 25

// pdf.js text items in a top-left coordinate space (PDF points)
export async function pdfPageWords(
  doc: PDFDocumentProxy,
  n: number,
): Promise<{ words: Word[]; chars: number }> {
  const page = await doc.getPage(n)
  const vp = page.getViewport({ scale: 1 })
  const content = await page.getTextContent()
  const words: Word[] = []
  let chars = 0
  for (const it of content.items) {
    if (!('str' in it) || !it.str.trim()) continue
    const [a, b, , , e, f] = it.transform as number[]
    const size = it.height || Math.hypot(a, b) || 10
    const bottom = vp.height - f
    words.push({ text: it.str, x0: e, x1: e + it.width, top: bottom - size, bottom, size, conf: 1 })
    chars += it.str.replace(/\s/g, '').length
  }
  return { words, chars }
}
