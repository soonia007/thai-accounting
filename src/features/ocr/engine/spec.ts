/**
 * TypeScript port of pdfstruct's field specs (src/pdfstruct/fields.py, soonia007/pdf-structure-extractor):
 * each field is found by `regex` over the page text, by a printed `label`, or as a `table` by its
 * header cells, then converted (string / number / date). Rule-based and deterministic.
 */
import { lineCells } from './layout'
import type { Page } from './types'

type ScalarType = 'string' | 'number' | 'date'
export interface FieldSpec {
  name: string
  type?: ScalarType | 'table'
  regex?: string
  label?: string[]
  /** header text → column key (+ type) */
  columns?: Record<string, { key: string; type?: ScalarType }>
  /** value must match this regex (label / regex methods) */
  pattern?: string
  all?: boolean
  required?: boolean
}

export interface FieldValue {
  found: boolean
  value: unknown
  /** 0..1: how the value was found × how well its text was read */
  confidence: number | null
  method?: string
}

// ---------------------------------------------------------------- conversion
const THAI_DIGITS = /[๐-๙]/g
const thaiDigits = (s: string) => s.replace(THAI_DIGITS, (c) => String(c.charCodeAt(0) - 0x0e50))
const NUMBER = /\(?-?\d[\d,]*(?:\.\d+)?\)?|-?\.\d+/
const TH_MONTHS: [string, string][] = [
  ['มกราคม', 'ม.ค.'],
  ['กุมภาพันธ์', 'ก.พ.'],
  ['มีนาคม', 'มี.ค.'],
  ['เมษายน', 'เม.ย.'],
  ['พฤษภาคม', 'พ.ค.'],
  ['มิถุนายน', 'มิ.ย.'],
  ['กรกฎาคม', 'ก.ค.'],
  ['สิงหาคม', 'ส.ค.'],
  ['กันยายน', 'ก.ย.'],
  ['ตุลาคม', 'ต.ค.'],
  ['พฤศจิกายน', 'พ.ย.'],
  ['ธันวาคม', 'ธ.ค.'],
]
const EN_MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
]

function year(y: number) {
  if (y < 100) y += 2000
  return y > 2400 ? y - 543 : y // Buddhist era → CE
}
function monthIndex(word: string): number | null {
  const w = word.trim().toLowerCase().replace(/\.+$/, '')
  for (let i = 0; i < 12; i++) {
    const [full, abbr] = TH_MONTHS[i]
    if (w === full || w === abbr.replace(/\.$/, '') || w === abbr.replace(/\./g, '')) return i + 1
  }
  const en = EN_MONTHS.findIndex((m) => w.startsWith(m))
  return en >= 0 ? en + 1 : null
}
function iso(y: number, m: number, d: number): string {
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error(`not a date: ${y}-${m}-${d}`)
  }
  return dt.toISOString().slice(0, 10)
}

export function toDate(raw: string): string {
  const s = thaiDigits(raw)
  let m: RegExpMatchArray | null
  if ((m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return iso(year(+m[1]), +m[2], +m[3])
  if ((m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) return iso(year(+m[3]), +m[2], +m[1])
  if ((m = s.match(/(\d{1,2})\s*([^\d\s,]+\.?(?:[^\d\s,]+\.?)?)\s*,?\s*(\d{2,4})/))) {
    const mo = monthIndex(m[2])
    if (mo == null) throw new Error(`unknown month in ${raw}`)
    let y = +m[3]
    if (y < 100 && /[\u0e00-\u0e7f]/.test(m[2])) y += 2500 // "5 มี.ค. 69" → พ.ศ. 2569
    return iso(year(y), mo, +m[1])
  }
  if ((m = s.match(/([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/))) {
    const mo = monthIndex(m[1])
    if (mo == null) throw new Error(`unknown month in ${raw}`)
    return iso(year(+m[3]), mo, +m[2])
  }
  throw new Error(`not a date: ${raw}`)
}

export function toNumber(raw: string): number {
  const m = thaiDigits(raw).match(NUMBER)
  if (!m) throw new Error(`not a number: ${raw}`)
  const tok = m[0]
  const neg = tok.startsWith('(') && tok.endsWith(')')
  const val = Number(tok.replace(/[()]/g, '').replace(/,/g, ''))
  if (!Number.isFinite(val)) throw new Error(`not a number: ${raw}`)
  return neg ? -val : val
}

export function convert(raw: string, type: ScalarType = 'string'): string | number {
  const s = raw.trim()
  if (type === 'number') return toNumber(s)
  if (type === 'date') return toDate(s)
  if (!s) throw new Error('empty')
  return s
}

// ---------------------------------------------------------------- locating
const SEP = /^[\s:：=#\-–—.|]+/
const fold = (s: string) => s.replace(/\s+/g, '').toLowerCase()
const WEIGHT = {
  'label:same-line': 0.95,
  'label:next-line': 0.85,
  regex: 0.92,
  table: 0.9,
} as const
type Method = keyof typeof WEIGHT

function* byLabel(pages: Page[], spec: FieldSpec) {
  const labels = (spec.label ?? []).map((l) => l.toLowerCase())
  for (const page of pages) {
    const lines = page.lines
    for (let i = 0; i < lines.length; i++) {
      const low = lines[i].text.toLowerCase()
      for (const lb of labels) {
        const pos = low.indexOf(lb)
        if (pos < 0) continue
        const rest = lines[i].text
          .slice(pos + lb.length)
          .replace(SEP, '')
          .trim()
        if (rest) yield { raw: rest, conf: lines[i].conf, method: 'label:same-line' as Method }
        if (i + 1 < lines.length) {
          yield {
            raw: lines[i + 1].text.trim(),
            conf: lines[i + 1].conf,
            method: 'label:next-line' as Method,
          }
        }
      }
    }
  }
}

function* byRegex(pages: Page[], spec: FieldSpec) {
  const rx = new RegExp(spec.regex!, 'gmu')
  for (const page of pages) {
    const starts: number[] = []
    let at = 0
    for (const l of page.lines) {
      starts.push(at)
      at += l.text.length + 1
    }
    for (const m of page.text.matchAll(rx)) {
      let li = 0
      while (li + 1 < starts.length && starts[li + 1] <= (m.index ?? 0)) li++
      yield { raw: m[1] ?? m[0], conf: page.lines[li]?.conf ?? 1, method: 'regex' as Method }
    }
  }
}

function applyPattern(raw: string, spec: FieldSpec): string | null {
  if (!spec.pattern) return raw
  const m = raw.match(new RegExp(spec.pattern, 'u'))
  return m ? (m[1] ?? m[0]) : null
}

const STOP =
  /^(รวม|ยอดรวม|ราคาก่อนภาษี|ภาษีมูลค่าเพิ่ม|ส่วนลด|หัก|หมายเหตุ|sub\s*total|total|vat|discount|grand)/i

/** A table found by its header cells; rows are the lines below it, split into the header's columns. */
function extractTable(pages: Page[], spec: FieldSpec): FieldValue {
  const wanted = Object.entries(spec.columns ?? {}).map(([h, col]) => ({ h: fold(h), col }))
  const rows: Record<string, unknown>[] = []
  let found = false
  let minConf = 1
  for (const page of pages) {
    for (let i = 0; i < page.lines.length; i++) {
      const cells = lineCells(page.lines[i], page.ocr)
      // a header may be split over 2–3 pieces by OCR ("ร าคา ต่อหน่วย"): try runs of cells
      const spans: { text: string; x0: number; x1: number; from: number; to: number }[] = []
      for (let k = 0; k < cells.length; k++) {
        for (let n = 1; n <= 3 && k + n <= cells.length; n++) {
          const run = cells.slice(k, k + n)
          spans.push({
            text: fold(run.map((x) => x.text).join('')),
            x0: run[0].x0,
            x1: run[n - 1].x1,
            from: k,
            to: k + n - 1,
          })
        }
      }
      const used = new Set<number>()
      const free = (sp: (typeof spans)[number]) => {
        for (let k = sp.from; k <= sp.to; k++) if (used.has(k)) return false
        return true
      }
      const cols = wanted.map((w) => {
        const sp =
          spans.find((x) => free(x) && x.text === w.h) ??
          spans.find((x) => free(x) && x.to === x.from && x.text.includes(w.h))
        if (!sp) return null
        for (let k = sp.from; k <= sp.to; k++) used.add(k)
        return { ...w, x0: sp.x0, x1: sp.x1 }
      })
      if (cols.some((c) => c == null)) continue
      found = true
      const ordered = (cols as NonNullable<(typeof cols)[number]>[])
        .slice()
        .sort((a, b) => a.x0 - b.x0)
      // distance from a value to a column's header (0 when they overlap)
      const dist = (x0: number, x1: number, c: (typeof ordered)[number]) =>
        Math.max(0, c.x0 - x1, x0 - c.x1) + Math.abs((x0 + x1) / 2 - (c.x0 + c.x1) / 2) * 1e-3
      const colOf = (x0: number, x1: number) =>
        ordered.reduce((best, c) => (dist(x0, x1, c) < dist(x0, x1, best) ? c : best), ordered[0])
      let prevBottom = page.lines[i].bottom
      for (let r = i + 1; r < page.lines.length; r++) {
        const line = page.lines[r]
        const height = Math.max(line.bottom - line.top, 1)
        if (STOP.test(line.text.replace(/\s+/g, '')) || line.top - prevBottom > height * 2.5) break
        prevBottom = line.bottom
        const rec: Record<string, unknown> = {}
        const best: Record<string, number> = {}
        for (const cell of lineCells(line, page.ocr)) {
          const col = colOf(cell.x0, cell.x1)
          const key = col.col.key
          const d = dist(cell.x0, cell.x1, col)
          if (col.col.type === 'number') {
            // one number per column: the one right under its header
            if (best[key] == null || d < best[key]) {
              rec[key] = cell.text
              best[key] = d
            }
          } else {
            const prev = rec[key]
            rec[key] = typeof prev === 'string' ? `${prev} ${cell.text}` : cell.text
          }
          minConf = Math.min(minConf, cell.conf)
        }
        const out: Record<string, unknown> = {}
        let numeric = 0
        for (const { col } of ordered) {
          const raw = rec[col.key]
          if (typeof raw !== 'string') {
            out[col.key] = null
            continue
          }
          try {
            out[col.key] = convert(raw, col.type)
            if (col.type === 'number') numeric++
          } catch {
            out[col.key] = null
          }
        }
        // a line with only words is the previous item's description running on
        if (numeric === 0 && rows.length && typeof out.description === 'string') {
          rows[rows.length - 1].description =
            `${rows[rows.length - 1].description ?? ''} ${out.description}`.trim()
          continue
        }
        if (Object.values(out).some((v) => v != null)) rows.push(out)
      }
      i = page.lines.length // one table per page
    }
  }
  if (!found) return { found: false, value: null, confidence: null }
  return { found: true, value: rows, confidence: round2(WEIGHT.table * minConf), method: 'table' }
}

const round2 = (n: number) => Math.round(n * 100) / 100

export function evaluateField(pages: Page[], spec: FieldSpec): FieldValue {
  if (spec.type === 'table') return extractTable(pages, spec)
  const hits: FieldValue[] = []
  const candidates = spec.label ? byLabel(pages, spec) : byRegex(pages, spec)
  for (const c of candidates) {
    const picked = applyPattern(c.raw, spec)
    if (picked == null) continue
    let value: string | number
    try {
      value = convert(picked, spec.type as ScalarType | undefined)
    } catch {
      continue
    }
    const hit = {
      found: true,
      value,
      confidence: round2(WEIGHT[c.method] * c.conf),
      method: c.method,
    }
    if (!spec.all) return hit
    if (!hits.some((h) => h.value === value)) hits.push(hit)
  }
  if (spec.all && hits.length) {
    return {
      found: true,
      value: hits.map((h) => h.value),
      confidence: Math.min(...hits.map((h) => h.confidence ?? 1)),
      method: hits[0].method,
    }
  }
  return { found: false, value: null, confidence: null }
}

export function applySpec(pages: Page[], fields: FieldSpec[]) {
  const values: Record<string, unknown> = {}
  const details: Record<string, FieldValue> = {}
  const missing: string[] = []
  for (const f of fields) {
    let r: FieldValue
    try {
      r = evaluateField(pages, f)
    } catch {
      r = { found: false, value: null, confidence: null }
    }
    values[f.name] = r.value
    details[f.name] = r
    if (f.required && !r.found) missing.push(f.name)
  }
  return { fields: values, details, missing }
}

/** tools/ocr-connector/thai-documents.spec.yaml, the same fields for Thai purchase documents. */
export const THAI_DOCUMENTS: FieldSpec[] = [
  {
    name: 'title',
    regex:
      '(ใบกำกับภาษี[^\\n]*|ใบเสร็จรับเงิน[^\\n]*|ใบแจ้งหนี้[^\\n]*|บิลเงินสด[^\\n]*|ใบลดหนี้[^\\n]*|ใบเพิ่มหนี้[^\\n]*|Tax Invoice[^\\n]*|Receipt[^\\n]*|Invoice[^\\n]*)',
  },
  {
    name: 'document_number',
    label: ['เลขที่', 'Invoice No', 'No.'],
    pattern: '[A-Za-z0-9][A-Za-z0-9/_.-]*',
    required: true,
  },
  { name: 'issue_date', type: 'date', label: ['วันที่', 'Date'], required: true },
  { name: 'tax_ids', regex: '(?<!\\d)(\\d{13})(?!\\d)', all: true },
  { name: 'branch', regex: '(สำนักงานใหญ่|สาขา(?:ที่)?\\s*\\d{1,5}|Head Office|Branch\\s*\\d{1,5})' },
  { name: 'seller_name', regex: '^((?:บริษัท|ห้างหุ้นส่วน|หจก\\.|ร้าน)[^\\n]+)' },
  { name: 'buyer_name', label: ['ลูกค้า', 'ผู้ซื้อ', 'Customer', 'Bill To'] },
  { name: 'subtotal', type: 'number', label: ['รวมเงิน', 'ราคาก่อนภาษี', 'มูลค่าสินค้า', 'Subtotal'] },
  { name: 'discount', type: 'number', label: ['ส่วนลด', 'Discount'] },
  { name: 'vat_rate', type: 'number', regex: 'ภาษีมูลค่าเพิ่ม\\s*(\\d+(?:\\.\\d+)?)\\s*%' },
  {
    name: 'vat_amount',
    type: 'number',
    regex: 'ภาษีมูลค่าเพิ่ม(?:\\s*\\d+(?:\\.\\d+)?\\s*%)?\\s+([\\d,]+\\.\\d{2})',
  },
  { name: 'wht_rate', type: 'number', regex: 'หัก(?:ภาษี)?\\s*ณ\\s*ที่จ่าย\\s*(\\d+(?:\\.\\d+)?)\\s*%' },
  {
    name: 'wht_amount',
    type: 'number',
    regex: 'หัก(?:ภาษี)?\\s*ณ\\s*ที่จ่าย(?:\\s*\\d+(?:\\.\\d+)?\\s*%)?\\s+([\\d,]+\\.\\d{2})',
  },
  {
    name: 'total',
    type: 'number',
    label: ['ยอดรวมทั้งสิ้น', 'รวมทั้งสิ้น', 'จำนวนเงินรวมทั้งสิ้น', 'Grand Total', 'Total'],
    required: true,
  },
  {
    name: 'lines',
    type: 'table',
    columns: {
      รายการ: { key: 'description' },
      จำนวน: { key: 'qty', type: 'number' },
      ราคาต่อหน่วย: { key: 'unit_price', type: 'number' },
      จำนวนเงิน: { key: 'amount', type: 'number' },
    },
  },
  {
    name: 'lines_unit',
    type: 'table',
    columns: {
      รายการ: { key: 'description' },
      จำนวน: { key: 'qty', type: 'number' },
      หน่วยละ: { key: 'unit_price', type: 'number' },
      จำนวนเงิน: { key: 'amount', type: 'number' },
    },
  },
  {
    name: 'lines_simple',
    type: 'table',
    columns: { รายการ: { key: 'description' }, จำนวนเงิน: { key: 'amount', type: 'number' } },
  },
  {
    name: 'lines_en',
    type: 'table',
    columns: {
      description: { key: 'description' },
      qty: { key: 'qty', type: 'number' },
      'unit price': { key: 'unit_price', type: 'number' },
      amount: { key: 'amount', type: 'number' },
    },
  },
]
