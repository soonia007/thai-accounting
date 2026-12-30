import type { Line, Page, Word } from './types'

// pdfstruct normalize.py: control chars, ligatures, Thai SARA AM, NFC, spaces
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff]/g
const SPACES = /[ \t\u00a0\u2000-\u200b\u3000]+/g

export function normalizeText(text: string): string {
  return text
    .replace(CONTROL, '')
    .replace(/[\ufb00-\ufb06]/g, (c) => c.normalize('NFKC'))
    .replace(/\u0e4d\s?\u0e32/g, '\u0e33')
    .normalize('NFC')
    .replace(SPACES, ' ')
    .trim()
}

const THAI = /[\u0e00-\u0e7f]/

/**
 * Tesseract splits Thai into small pieces ("ร า ย ก า ร"); between two Thai pieces a space is kept
 * only where the gap on the page is a real word gap.
 */
function lineText(words: Word[], ocr = false): string {
  let out = ''
  let prev: Word | null = null
  for (const w of words) {
    const gap = prev ? w.x0 - prev.x1 : 0
    const thaiJoin = ocr && prev && THAI.test(prev.text.slice(-1)) && THAI.test(w.text[0])
    const limit = thaiJoin ? 0.45 : ocr ? 0.25 : 0.15
    if (prev && gap > limit * Math.max(w.size, 1)) out += ' '
    out += w.text
    prev = w
  }
  return normalizeText(out)
}

/** Group words into reading-order lines (same baseline band), left to right. */
export function wordsToLines(words: Word[], ocr = false): Line[] {
  const sorted = words.filter((w) => w.text.trim()).sort((a, b) => a.top - b.top || a.x0 - b.x0)
  const groups: Word[][] = []
  for (const w of sorted) {
    const mid = (w.top + w.bottom) / 2
    const g = groups.find((ws) => {
      const top = Math.min(...ws.map((x) => x.top))
      const bottom = Math.max(...ws.map((x) => x.bottom))
      const h = bottom - top
      return (
        mid >= top - h * 0.1 &&
        mid <= bottom + h * 0.1 &&
        Math.abs((top + bottom) / 2 - mid) < h * 0.6
      )
    })
    if (g) g.push(w)
    else groups.push([w])
  }
  return groups
    .map((ws) => {
      ws.sort((a, b) => a.x0 - b.x0)
      return {
        words: ws,
        text: lineText(ws, ocr),
        top: Math.min(...ws.map((x) => x.top)),
        bottom: Math.max(...ws.map((x) => x.bottom)),
        conf: Math.min(...ws.map((x) => x.conf)),
      }
    })
    .filter((l) => l.text)
    .sort((a, b) => a.top - b.top)
}

export function makePage(number: number, words: Word[], ocr: boolean): Page {
  const lines = wordsToLines(words, ocr)
  return { number, lines, text: lines.map((l) => l.text).join('\n'), ocr }
}

/** Cells of a line: runs of words separated by a wide gap (a table column gap). */
export function lineCells(
  line: Line,
  ocr = false,
): { text: string; x0: number; x1: number; conf: number }[] {
  const cells: Word[][] = []
  for (const w of line.words) {
    const cur = cells[cells.length - 1]
    const prev = cur?.[cur.length - 1]
    if (prev && w.x0 - prev.x1 <= 1.2 * Math.max(w.size, prev.size, 1)) cur.push(w)
    else cells.push([w])
  }
  return cells.map((ws) => ({
    text: lineText(ws, ocr),
    x0: ws[0].x0,
    x1: ws[ws.length - 1].x1,
    conf: Math.min(...ws.map((x) => x.conf)),
  }))
}
