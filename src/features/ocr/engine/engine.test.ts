// @vitest-environment node
// The TypeScript port reads the sample bills the same way pdfstruct (Python) did:
// samples/ocr/*.json were produced by pdfstruct + tools/ocr-connector from the same PDFs.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makePage } from './layout'
import { toContract } from './mapping'
import { pdfPageWords } from './pdf'
import { applySpec, THAI_DOCUMENTS, toDate, toNumber } from './spec'

const root = join(__dirname, '../../../..')

async function read(name: string) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const data = new Uint8Array(
    readFileSync(join(root, 'tools/ocr-connector/samples', `${name}.pdf`)),
  )
  const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise
  const pages = []
  for (let n = 1; n <= doc.numPages; n++)
    pages.push(makePage(n, (await pdfPageWords(doc, n)).words, false))
  return toContract(
    applySpec(pages, THAI_DOCUMENTS),
    { name: `${name}.pdf`, sha256: null, pages: doc.numPages },
    { version: 't', ocrUsed: false },
  )
}

const KEYS = [
  'document_type',
  'document_number',
  'issue_date',
  'seller',
  'buyer',
  'lines',
  'subtotal',
  'discount',
  'vat_rate',
  'vat_amount',
  'wht_rate',
  'wht_amount',
  'total',
] as const

describe('in-app reader matches pdfstruct on the sample bills', () => {
  for (const name of ['tax-invoice', 'service-wht', 'receipt-no-vat']) {
    it(name, async () => {
      const expected = JSON.parse(readFileSync(join(root, 'samples/ocr', `${name}.json`), 'utf8'))
      const got = await read(name)
      for (const k of KEYS) expect({ [k]: got[k] }).toEqual({ [k]: expected[k] })
    })
  }
})

describe('Thai dates and numbers (pdfstruct fields.py)', () => {
  it('reads Buddhist-era and short Thai dates', () => {
    expect(toDate('15 ตุลาคม 2569')).toBe('2026-10-15')
    expect(toDate('5 มี.ค. 69')).toBe('2026-03-05')
    expect(toDate('๐๓/๑๑/๒๕๖๙')).toBe('2026-11-03')
    expect(toDate('2026-11-20')).toBe('2026-11-20')
    expect(toDate('Nov 20, 2026')).toBe('2026-11-20')
    expect(() => toDate('31/02/2026')).toThrow()
  })
  it('reads amounts', () => {
    expect(toNumber('ยอดรวม 2,247.00 บาท')).toBe(2247)
    expect(toNumber('(1,000.50)')).toBe(-1000.5)
    expect(toNumber('๑๒๓.๕๐')).toBe(123.5)
  })
})

describe('photos (OCR words)', () => {
  // words as Tesseract gives them for a phone photo: Thai split into pieces, amounts right-aligned
  const w = (text: string, x0: number, x1: number, top: number) => ({
    text,
    x0,
    x1,
    top,
    bottom: top + 20,
    size: 20,
    conf: 0.9,
  })
  const page = makePage(
    1,
    [
      w('บริษัท', 48, 110, 60),
      w('ซัพพ', 124, 160, 60),
      w('ล', 162, 170, 60),
      w('า', 172, 180, 60),
      w('ย', 182, 190, 60),
      w('เลขประจำตัวผู้เสียภาษี0105557000029', 48, 400, 100),
      w('ใบกำกับภาษี', 260, 400, 140),
      w('เลขที่RC-6913', 48, 180, 180),
      w('วันที่18', 610, 680, 180),
      w('ธันวาคม', 690, 760, 180),
      w('2569', 770, 808, 180),
      w('ร', 48, 60, 230),
      w('าย', 62, 90, 230),
      w('การ', 92, 116, 230),
      w('จำ', 391, 410, 230),
      w('น', 418, 428, 230),
      w('วน', 436, 452, 230),
      w('ร', 486, 496, 230),
      w('าคา', 506, 530, 230),
      w('ต่อหน่วย', 560, 606, 230),
      w('จำนวนเงิน', 670, 760, 230),
      w('กระดาษ', 48, 120, 260),
      w('A4', 126, 150, 260),
      w('5', 391, 401, 260),
      w('120.00', 486, 546, 260),
      w('600.00', 670, 730, 260),
      w('หมึกพิมพ์', 48, 130, 290),
      w('2', 391, 401, 290),
      w('450.00', 486, 546, 290),
      w('900.00', 670, 730, 290),
      w('ร', 468, 478, 340),
      w('วมเงิน', 480, 530, 340),
      w('1,500.00', 540, 616, 340),
      w('ภาษีมูลค่าเพิ่ม7%', 468, 610, 370),
      w('105.00', 620, 690, 370),
      w('ย', 468, 478, 400),
      w('อด', 482, 500, 400),
      w('รวม', 504, 530, 400),
      w('ทั้งสิ้น1,605.00', 534, 672, 400),
    ],
    true,
  )
  const got = toContract(
    applySpec([page], THAI_DOCUMENTS),
    { name: 'p.png', sha256: null, pages: 1 },
    { version: 't', ocrUsed: true },
  )

  it('joins Thai pieces and reads the amounts', () => {
    expect(got.seller.name).toBe('บริษัท ซัพพลาย')
    expect([
      got.document_number,
      got.issue_date,
      got.total,
      got.subtotal,
      got.vat_rate,
      got.vat_amount,
    ]).toEqual(['RC-6913', '2026-12-18', 1605, 1500, 7, 105])
  })
  it('finds the item table even when a header is split', () => {
    expect(got.lines).toEqual([
      { description: 'กระดาษ A4', qty: 5, unit_price: 120, amount: 600 },
      { description: 'หมึกพิมพ์', qty: 2, unit_price: 450, amount: 900 },
    ])
  })
})
