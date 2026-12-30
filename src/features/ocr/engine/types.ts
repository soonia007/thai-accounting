/** A word (or text run) with its box on the page, top-left origin, in PDF points or image pixels. */
export interface Word {
  text: string
  x0: number
  x1: number
  top: number
  bottom: number
  /** font size / text height */
  size: number
  /** 0..1 — 1 for a PDF text layer, Tesseract's confidence for OCR */
  conf: number
}

export interface Line {
  words: Word[]
  text: string
  top: number
  bottom: number
  conf: number
}

export interface Page {
  number: number
  lines: Line[]
  /** lines joined with \n */
  text: string
  ocr: boolean
}
