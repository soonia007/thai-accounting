/**
 * Spec output → FINORA contract ocr-document.v1 (port of tools/ocr-connector/finora_ocr/mapping.py).
 * Never invents a number the document does not show, except where it follows arithmetically
 * (amount = qty × unit price, subtotal = total − VAT); derived values get confidence 0.5.
 */
import type { FieldValue } from './spec'

const DERIVED = 0.5
const LINE_FIELDS = ['lines', 'lines_unit', 'lines_en', 'lines_simple'] as const

export const money = (v: unknown): number | null => {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return null
  // half-up on the decimal representation, like Python's Decimal quantize
  return (Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-9)) / 100
}

export function documentType(title: string | null | undefined): string {
  const t = (title ?? '').toLowerCase()
  const tax = t.includes('ใบกำกับภาษี') || t.includes('tax invoice')
  const receipt = t.includes('ใบเสร็จ') || t.includes('receipt')
  if (t.includes('ใบลดหนี้') || t.includes('credit note')) return 'credit_note'
  if (t.includes('ใบเพิ่มหนี้') || t.includes('debit note')) return 'debit_note'
  if (tax && receipt) return 'tax_invoice_receipt'
  if (tax) return 'tax_invoice'
  if (receipt) return 'receipt'
  if (t.includes('บิลเงินสด') || t.includes('cash bill')) return 'cash_bill'
  if (t.includes('ใบแจ้งหนี้') || t.includes('invoice')) return 'invoice'
  return 'other'
}

function taxIds(v: unknown): string[] {
  const vals = Array.isArray(v) ? v : v ? [v] : []
  const out: string[] = []
  for (const x of vals) {
    const s = String(x).replace(/\D/g, '')
    if (s.length === 13 && !out.includes(s)) out.push(s)
  }
  return out
}

interface Row {
  description?: unknown
  qty?: unknown
  unit_price?: unknown
  amount?: unknown
}

export interface ContractLine {
  description: string
  qty: number | null
  unit_price: number | null
  amount: number
}

function lines(fields: Record<string, unknown>, details: Record<string, FieldValue>) {
  for (const name of LINE_FIELDS) {
    const rows = fields[name] as Row[] | null
    if (!rows?.length) continue
    const out: ContractLine[] = []
    for (const r of rows) {
      const desc = String(r.description ?? '').trim()
      const qty = typeof r.qty === 'number' ? r.qty : null
      const unit = money(r.unit_price)
      let amount = money(r.amount)
      if (amount == null && qty != null && typeof r.unit_price === 'number') {
        amount = money(qty * r.unit_price)
      }
      if (!desc || amount == null) continue // blank / sub-total rows
      out.push({ description: desc.slice(0, 500), qty, unit_price: unit, amount })
    }
    if (out.length) return { rows: out, conf: details[name]?.confidence ?? null }
  }
  return { rows: [] as ContractLine[], conf: null }
}

export function toContract(
  spec: { fields: Record<string, unknown>; details: Record<string, FieldValue>; missing: string[] },
  file: { name: string; sha256: string | null; pages: number | null },
  engine: { version: string; ocrUsed: boolean },
) {
  const { fields, details } = spec
  const conf: Record<string, number> = {}
  const warnings: string[] = []
  const c = (field: string, key = field) => {
    const d = details[field]
    if (d?.found && d.confidence != null) conf[key] = d.confidence
  }
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

  const ids = taxIds(fields.tax_ids)
  const seller = {
    name: str(fields.seller_name),
    tax_id: ids[0] ?? null,
    branch: str(fields.branch),
    address: null,
  }
  const buyer = {
    name: str(fields.buyer_name),
    tax_id: ids[1] ?? null,
    branch: null,
    address: null,
  }
  c('seller_name', 'seller.name')
  c('buyer_name', 'buyer.name')
  if (ids.length) {
    c('tax_ids', 'seller.tax_id')
    if (ids.length > 1) c('tax_ids', 'buyer.tax_id')
  }
  if (ids.length > 2)
    warnings.push(`found ${ids.length} tax ids; used the first as seller, second as buyer`)

  const total = money(fields.total)
  const vatAmount = money(fields.vat_amount)
  let vatRate = typeof fields.vat_rate === 'number' ? fields.vat_rate : null
  let subtotal = money(fields.subtotal)
  const discount = money(fields.discount)
  for (const f of [
    'total',
    'vat_amount',
    'vat_rate',
    'subtotal',
    'discount',
    'wht_rate',
    'wht_amount',
    'document_number',
    'issue_date',
  ])
    c(f)
  if (subtotal == null && total != null) {
    subtotal = money(total - (vatAmount ?? 0))
    conf.subtotal = DERIVED
  }
  if (vatRate == null && vatAmount && subtotal) {
    const base = subtotal - (discount ?? 0)
    const guess = base ? Math.round((vatAmount / base) * 10000) / 100 : null
    if (guess != null && Math.abs(guess - 7) < 0.05) {
      vatRate = 7
      conf.vat_rate = DERIVED
    }
  }

  const found = lines(fields, details)
  let rows = found.rows
  if (rows.length) {
    if (found.conf != null) conf.lines = found.conf
  } else if (subtotal != null) {
    rows = [
      {
        description: str(fields.title) ?? 'ตามเอกสาร',
        qty: 1,
        unit_price: subtotal,
        amount: subtotal,
      },
    ]
    conf.lines = DERIVED
    warnings.push('no item table found; one line for the whole amount')
  }
  if (spec.missing.length) warnings.push(`not found: ${spec.missing.join(', ')}`)
  const title = str(fields.title)
  if (title) c('title', 'document_type')

  return {
    schema_version: '1' as const,
    document_type: documentType(title),
    document_number: str(fields.document_number),
    issue_date: str(fields.issue_date),
    due_date: null,
    seller,
    buyer,
    lines: rows,
    subtotal,
    discount,
    vat_rate: vatRate,
    vat_amount: vatAmount,
    wht_rate: typeof fields.wht_rate === 'number' ? fields.wht_rate : null,
    wht_amount: money(fields.wht_amount),
    total,
    currency: 'THB',
    confidence: conf,
    source_file: { name: file.name.slice(0, 255), sha256: file.sha256, pages: file.pages },
    engine: {
      name: 'pdfstruct-ts',
      version: engine.version,
      template: null,
      ocr_used: engine.ocrUsed,
    },
    warnings,
  }
}

export type OcrContract = ReturnType<typeof toContract>
