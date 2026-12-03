// Full demo account: a year of realistic bookkeeping that touches every function of FINORA,
// so the app can be explored with real-looking data (sales, purchases, payments, WHT, VAT,
// bank reconciliation, stock, fixed assets, journals, period close, OCR, two companies).
//
//   SUPABASE_URL=… SUPABASE_ANON_KEY=… SUPABASE_SERVICE_ROLE_KEY=… \
//   DEMO_EMAIL=… DEMO_PASSWORD=… node scripts/seed-full-demo.mjs
//
// Everything goes through the same RPCs the app uses (as the demo user), so every journal is real.
// The service-role key is used only to create the confirmed demo login and to play the OCR
// connector (agent RPCs). Run it once per email: it stops if the account already has a company.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const env = (k) => {
  const v = process.env[k]
  if (!v) throw new Error(`missing ${k}`)
  return v
}
const URL_ = env('SUPABASE_URL')
const EMAIL = env('DEMO_EMAIL').trim().toLowerCase()
const PASSWORD = env('DEMO_PASSWORD')
const admin = createClient(URL_, env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
})
const sb = createClient(URL_, env('SUPABASE_ANON_KEY'), { auth: { persistSession: false } })

const must = (r, what) => {
  if (r.error) throw new Error(`${what}: ${r.error.message} ${r.error.details ?? ''}`)
  return r.data
}
const rpc = async (fn, args) => must(await sb.rpc(fn, args), fn)

// ---------------------------------------------------------------- dates (Bangkok)
const today = process.env.DEMO_TODAY
  ? new Date(`${process.env.DEMO_TODAY}T12:00:00Z`)
  : new Date(Date.now() + 7 * 3600 * 1000)
const YEAR = today.getUTCFullYear()
const THIS_MONTH = today.getUTCMonth() + 1 // 1..12
const LAST_FULL = THIS_MONTH - 1 // months 1..LAST_FULL are complete
if (LAST_FULL < 3) throw new Error('run this from March onwards (needs a few complete months)')
const pad = (n) => String(n).padStart(2, '0')
const d = (m, day) => {
  const last = new Date(Date.UTC(YEAR, m, 0)).getUTCDate()
  return `${YEAR}-${pad(m)}-${pad(Math.min(day, last))}`
}
const addDays = (iso, n) => {
  const t = new Date(`${iso}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}
const TODAY = today.toISOString().slice(0, 10)

// deterministic "random" so every run tells the same story
let seed = 20261203
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
const between = (a, b) => Math.round(a + rnd() * (b - a))

// valid Thai 13-digit tax ids (checksum)
const taxId = (twelve) => {
  const ds = twelve.split('').map(Number)
  const sum = ds.reduce((s, x, i) => s + x * (13 - i), 0)
  return twelve + ((11 - (sum % 11)) % 10)
}

// ---------------------------------------------------------------- login
async function login() {
  const created = await admin.auth.admin.createUser({
    email: EMAIL,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: 'คุณเดโม่ ฟินอร่า' },
  })
  if (created.error && !/already|registered|exists/i.test(created.error.message)) {
    throw new Error(`createUser: ${created.error.message}`)
  }
  must(await sb.auth.signInWithPassword({ email: EMAIL, password: PASSWORD }), 'sign in')
  const existing = must(await sb.from('companies').select('id, name'), 'companies')
  if (existing.length) {
    throw new Error(`${EMAIL} already has ${existing.length} company(ies) — use another email`)
  }
}

// ---------------------------------------------------------------- helpers per company
function companyKit(cid) {
  const acc = {}
  const kit = {
    cid,
    async loadAccounts() {
      const rows = must(
        await sb.from('accounts').select('id, code').eq('company_id', cid),
        'accounts',
      )
      for (const r of rows) acc[r.code] = r.id
    },
    acc: (code) => {
      if (!acc[code]) throw new Error(`no account ${code}`)
      return acc[code]
    },
    async contacts(list) {
      const rows = must(
        await sb
          .from('contacts')
          .insert(list.map((c) => ({ company_id: cid, code: '', ...c })))
          .select('id, name'),
        'contacts',
      )
      return Object.fromEntries(rows.map((r) => [r.name, r.id]))
    },
    async products(list) {
      const rows = must(
        await sb
          .from('products')
          .insert(list.map((p) => ({ company_id: cid, code: '', ...p })))
          .select('id, name, sale_price, purchase_price, kind, wht_income_type'),
        'products',
      )
      return Object.fromEntries(rows.map((r) => [r.name, r]))
    },
    async doc(type, fields, lines, { post = true } = {}) {
      const id = await rpc('save_document', {
        p_doc: { company_id: cid, type, vat_mode: 'exclusive', ...fields, lines },
      })
      if (post) await rpc('post_document', { p_document_id: id })
      return id
    },
    async totals(id) {
      return must(
        await sb.from('documents').select('total, wht_total, contact_id').eq('id', id).single(),
        'document',
      )
    },
    /** pay/receive documents in full (WHT as withheld on the documents) */
    async settle(direction, date, docIds, accountId) {
      if (!docIds.length) return
      const docs = await Promise.all(docIds.map((x) => kit.totals(x)))
      const wht = docs.reduce((s, x) => s + Number(x.wht_total), 0)
      const total = docs.reduce((s, x) => s + Number(x.total), 0)
      const id = await rpc('save_payment', {
        p_pay: {
          company_id: cid,
          direction,
          pay_date: date,
          contact_id: docs[0].contact_id,
          payment_account_id: accountId,
          amount: Math.round((total - wht) * 100) / 100,
          wht_amount: wht,
          wht_condition: 'withhold',
          allocations: docIds.map((x, i) => ({
            document_id: x,
            amount: Number(docs[i].total),
            wht_amount: Number(docs[i].wht_total),
          })),
        },
      })
      await rpc('post_payment', { p_payment_id: id })
      return id
    },
    async journal(date, memo, lines) {
      const id = await rpc('save_manual_journal', {
        p_payload: {
          company_id: cid,
          entry_date: date,
          memo,
          lines: lines.map(([code, debit, credit, description]) => ({
            account_id: kit.acc(code),
            debit,
            credit,
            description: description ?? memo,
          })),
        },
      })
      await rpc('post_manual_journal', { p_id: id })
      return id
    },
  }
  return kit
}

const line = (p, qty, over = {}) => ({
  product_id: p.id,
  description: p.name,
  item_kind: p.kind,
  qty,
  unit_price: over.price ?? (over.buy ? p.purchase_price : p.sale_price),
  discount: over.discount ?? 0,
  vat_type: 'standard',
  wht_rate: over.wht ?? 0,
  wht_income_type: over.wht ? (p.wht_income_type ?? 'service') : null,
})
const expenseLine = (accountId, description, amount, wht = 0, type = null) => ({
  description,
  item_kind: 'service',
  qty: 1,
  unit_price: amount,
  account_id: accountId,
  vat_type: 'standard',
  wht_rate: wht,
  wht_income_type: wht ? type : null,
})

// ================================================================ company A — trading, VAT
async function seedTrading() {
  const cid = await rpc('create_company', {
    p_name: 'บริษัท บ้านกาแฟ เทรดดิ้ง จำกัด',
    p_business_type: 'trading',
    p_vat_registered: true,
    p_vat_rate: 7,
    p_tax_id: taxId('010555812345'),
    p_address: '128/9 ถนนพระราม 9 แขวงห้วยขวาง เขตห้วยขวาง กรุงเทพมหานคร 10310',
  })
  const k = companyKit(cid)
  await k.loadAccounts()
  await rpc('set_cost_method', { p_company_id: cid, p_method: 'fifo' })
  await rpc('init_asset_categories', { p_company_id: cid })

  const bankId = await rpc('create_bank_account_with_ledger', {
    p_company_id: cid,
    p_bank_code: 'KBANK',
    p_account_number: '123-8-45678-9',
    p_account_name: 'บจก. บ้านกาแฟ เทรดดิ้ง',
    p_branch: 'พระราม 9',
    p_kind: 'current',
    p_ledger_code: '1121',
    p_ledger_name: 'ธนาคารกสิกรไทย กระแสรายวัน',
  })
  await k.loadAccounts()
  const BANK = k.acc('1121')
  const CASH = k.acc('1110')

  const C = await k.contacts(
    [
      {
        name: 'บริษัท คาเฟ่ อเมซอน พลัส จำกัด',
        contact_type: 'customer',
        entity_type: 'juristic',
        tax_id: taxId('010556001234'),
        credit_term_days: 30,
        address: '55 ถนนสีลม กรุงเทพฯ 10500',
        phone: '02-234-5678',
        email: 'ap@cafeplus.example',
      },
      {
        name: 'โรงแรม ริเวอร์ไซด์ แกรนด์ จำกัด',
        contact_type: 'customer',
        entity_type: 'juristic',
        tax_id: taxId('010554007788'),
        credit_term_days: 30,
        address: '9 ถนนเจริญกรุง กรุงเทพฯ 10100',
      },
      {
        name: 'บริษัท ดอยช้าง คอฟฟี่ เฮาส์ จำกัด',
        contact_type: 'customer',
        entity_type: 'juristic',
        tax_id: taxId('050556003311'),
        credit_term_days: 45,
        address: '22 ถนนนิมมานเหมินท์ เชียงใหม่ 50200',
      },
      {
        name: 'ร้าน กาแฟบ้านสวน (คุณสมศรี)',
        contact_type: 'customer',
        entity_type: 'individual',
        tax_id: taxId('310990012345'),
        credit_term_days: 15,
        address: '7 ม.3 ต.บางกระสอ นนทบุรี 11000',
      },
      {
        name: 'บริษัท ออฟฟิศ ฮับ เซอร์วิส จำกัด',
        contact_type: 'customer',
        entity_type: 'juristic',
        tax_id: taxId('010556109876'),
        credit_term_days: 30,
        address: '1 อาคารเอ็มไพร์ ถนนสาทร กรุงเทพฯ 10120',
      },
      {
        name: 'มหาวิทยาลัยเทคโนโลยีตัวอย่าง',
        contact_type: 'customer',
        entity_type: 'juristic',
        tax_id: taxId('099400012345'),
        credit_term_days: 60,
        address: '99 ถนนพหลโยธิน ปทุมธานี 12120',
      },
      {
        name: 'บริษัท เมล็ดกาแฟไทย จำกัด',
        contact_type: 'vendor',
        entity_type: 'juristic',
        tax_id: taxId('050555004455'),
        credit_term_days: 30,
        address: '18 ถนนเชียงใหม่-ลำปาง เชียงใหม่ 50300',
      },
      {
        name: 'บริษัท อิตาเลียน เอสเปรสโซ่ อิมพอร์ต จำกัด',
        contact_type: 'vendor',
        entity_type: 'juristic',
        tax_id: taxId('010555601122'),
        credit_term_days: 45,
        address: '300 ถนนบางนา-ตราด สมุทรปราการ 10540',
      },
      {
        name: 'นายประเสริฐ มั่นคง (เจ้าของอาคาร)',
        contact_type: 'vendor',
        entity_type: 'individual',
        tax_id: taxId('110170023070'),
        credit_term_days: 0,
        address: '128 ถนนพระราม 9 กรุงเทพฯ 10310',
      },
      {
        name: 'นางสาวนิชา ออกแบบดี (ฟรีแลนซ์)',
        contact_type: 'vendor',
        entity_type: 'individual',
        tax_id: taxId('110350078901'),
        credit_term_days: 7,
        address: '45 ซอยอารีย์ กรุงเทพฯ 10400',
      },
      {
        name: 'บริษัท ดิจิทัล แอด มีเดีย จำกัด',
        contact_type: 'vendor',
        entity_type: 'juristic',
        tax_id: taxId('010556207654'),
        credit_term_days: 30,
        address: '88 ถนนรัชดาภิเษก กรุงเทพฯ 10400',
      },
      {
        name: 'บริษัท ส่งไว โลจิสติกส์ จำกัด',
        contact_type: 'vendor',
        entity_type: 'juristic',
        tax_id: taxId('010555309988'),
        credit_term_days: 15,
        address: '5 ถนนวิภาวดีรังสิต กรุงเทพฯ 10900',
      },
      {
        name: 'สำนักงานบัญชี ตรงเวลา',
        contact_type: 'vendor',
        entity_type: 'juristic',
        tax_id: taxId('010555401234'),
        credit_term_days: 15,
        address: '12 ถนนลาดพร้าว กรุงเทพฯ 10230',
      },
      {
        name: 'บริษัท ไอทีโปร ซัพพลาย จำกัด',
        contact_type: 'vendor',
        entity_type: 'juristic',
        tax_id: taxId('010555512345'),
        credit_term_days: 30,
        address: '9 ถนนเพชรบุรี กรุงเทพฯ 10400',
      },
    ].map((c) => ({ email: null, phone: null, ...c })),
  )
  const customers = Object.keys(C).slice(0, 6)

  const P = await k.products(
    [
      {
        name: 'เครื่องชงกาแฟเอสเปรสโซ่ 2 หัว',
        kind: 'product',
        unit: 'เครื่อง',
        sale_price: 98000,
        purchase_price: 61000,
        track_stock: true,
        reorder_level: 2,
      },
      {
        name: 'เครื่องบดกาแฟ Pro 64mm',
        kind: 'product',
        unit: 'เครื่อง',
        sale_price: 18900,
        purchase_price: 12500,
        track_stock: true,
        reorder_level: 3,
      },
      {
        name: 'เมล็ดกาแฟอาราบิก้า คั่วกลาง 1 กก.',
        kind: 'product',
        unit: 'ถุง',
        sale_price: 690,
        purchase_price: 430,
        track_stock: true,
        reorder_level: 60,
      },
      {
        name: 'เมล็ดกาแฟโรบัสต้า คั่วเข้ม 1 กก.',
        kind: 'product',
        unit: 'ถุง',
        sale_price: 520,
        purchase_price: 310,
        track_stock: true,
        reorder_level: 40,
      },
      {
        name: 'เหยือกตีฟองนม 600 มล.',
        kind: 'product',
        unit: 'ใบ',
        sale_price: 450,
        purchase_price: 220,
        track_stock: true,
        reorder_level: 20,
      },
      {
        name: 'ค่าติดตั้งและอบรมบาริสต้า',
        kind: 'service',
        unit: 'งาน',
        sale_price: 6500,
        purchase_price: null,
        wht_income_type: 'service',
      },
      {
        name: 'ค่าบริการบำรุงรักษาเครื่องรายเดือน',
        kind: 'service',
        unit: 'เดือน',
        sale_price: 2800,
        purchase_price: null,
        wht_income_type: 'service',
      },
    ].map((p) => ({ wht_income_type: null, reorder_level: null, track_stock: false, ...p })),
  )
  const MACHINE = P['เครื่องชงกาแฟเอสเปรสโซ่ 2 หัว']
  const GRINDER = P['เครื่องบดกาแฟ Pro 64mm']
  const ARABICA = P['เมล็ดกาแฟอาราบิก้า คั่วกลาง 1 กก.']
  const ROBUSTA = P['เมล็ดกาแฟโรบัสต้า คั่วเข้ม 1 กก.']
  const PITCHER = P['เหยือกตีฟองนม 600 มล.']
  const INSTALL = P['ค่าติดตั้งและอบรมบาริสต้า']
  const MAINT = P['ค่าบริการบำรุงรักษาเครื่องรายเดือน']

  // ---- opening: capital, loan from director, opening stock
  await k.journal(d(1, 2), 'ทุนจดทะเบียนชำระแล้ว', [
    ['1121', 2000000, 0],
    ['3100', 0, 2000000],
  ])
  await k.journal(d(1, 2), 'เงินกู้ยืมจากกรรมการ', [
    ['1121', 300000, 0],
    ['2220', 0, 300000],
  ])
  await k.journal(d(1, 2), 'เบิกเงินสดย่อยเข้ากล่อง', [
    ['1110', 20000, 0],
    ['1121', 0, 20000],
  ])
  await rpc('post_stock_adjustment', {
    p_payload: {
      company_id: cid,
      adj_date: d(1, 2),
      kind: 'opening',
      notes: 'ยอดยกมาต้นปี',
      lines: [
        { product_id: MACHINE.id, qty: 4, unit_cost: 60000 },
        { product_id: GRINDER.id, qty: 8, unit_cost: 12000 },
        { product_id: ARABICA.id, qty: 150, unit_cost: 420 },
        { product_id: ROBUSTA.id, qty: 100, unit_cost: 300 },
        { product_id: PITCHER.id, qty: 60, unit_cost: 210 },
      ],
    },
  })

  // ---- fixed assets bought on bills, plus a van brought in at book value
  const itBill = await k.doc(
    'bill',
    {
      doc_date: d(1, 8),
      due_date: d(1, 31),
      contact_id: C['บริษัท ไอทีโปร ซัพพลาย จำกัด'],
      reference: 'IT-6901',
    },
    [
      {
        description: 'โน้ตบุ๊ก 14" สำหรับฝ่ายขาย',
        item_kind: 'product',
        qty: 2,
        unit_price: 38500,
        account_id: k.acc('1210'),
        vat_type: 'standard',
        wht_rate: 0,
      },
      {
        description: 'เครื่องพิมพ์ใบกำกับภาษีเลเซอร์',
        item_kind: 'product',
        qty: 1,
        unit_price: 14900,
        account_id: k.acc('1210'),
        vat_type: 'standard',
        wht_rate: 0,
      },
    ],
  )
  const cats = must(
    await sb.from('asset_categories').select('id, name').eq('company_id', cid),
    'categories',
  )
  const cat = (name) => cats.find((c) => c.name === name)?.id ?? cats[0].id
  const itLines = must(
    await sb.from('document_lines').select('id, description').eq('document_id', itBill),
    'lines',
  )
  for (const l of itLines) {
    await rpc('register_fixed_asset', {
      p_payload: {
        company_id: cid,
        name: l.description,
        category_id: cat('คอมพิวเตอร์และอุปกรณ์'),
        source: 'document',
        source_line_id: l.id,
      },
    })
  }
  await rpc('register_fixed_asset', {
    p_payload: {
      company_id: cid,
      name: 'รถกระบะส่งของ ISUZU D-Max (ทะเบียน 3ฒข-4521)',
      category_id: cat('ยานพาหนะ'),
      source: 'opening',
      acquired_on: `${YEAR - 2}-01-15`,
      cost: 720000,
      life_months: 60,
      salvage: 1,
      opening_accum: 288000,
      opening_date: `${YEAR - 1}-12-31`,
    },
  })
  // ---- twelve months of trading
  const openSales = [] // [{id, due}]
  const openBills = []
  const keepOverdue = new Set() // a few invoices left unpaid for the aging report
  for (let m = 1; m <= LAST_FULL; m++) {
    const grow = 1 + m * 0.06

    // pay last month's supplier bills (due) and collect customer invoices
    for (const b of openBills.splice(0)) {
      if (b.due <= d(m, 31))
        await k.settle('paid', b.due >= d(m, 1) ? b.due : d(m, 5), [b.id], BANK)
      else openBills.push(b)
    }
    for (const s of openSales.splice(0)) {
      if (keepOverdue.has(s.id)) continue
      if (s.due <= d(m, 28)) {
        const when = addDays(s.due, between(-5, 6))
        await k.settle(
          'received',
          when > d(m, 28) ? d(m, 28) : when < d(m, 1) ? d(m, 2) : when,
          [s.id],
          BANK,
        )
      } else openSales.push(s)
    }

    // stock purchases: beans every month, equipment every other month (with PO first)
    const beans = await k.doc(
      'bill',
      {
        doc_date: d(m, 2),
        due_date: addDays(d(m, 2), 30),
        contact_id: C['บริษัท เมล็ดกาแฟไทย จำกัด'],
        reference: `BT-${YEAR}${pad(m)}`,
      },
      [
        line(ARABICA, Math.round(between(150, 180) * grow), { buy: true }),
        line(ROBUSTA, Math.round(between(40, 55) * grow), { buy: true }),
      ],
    )
    openBills.push({ id: beans, due: addDays(d(m, 2), 30) })
    {
      await k.doc(
        'purchase_order',
        {
          doc_date: d(m, 1),
          due_date: d(m, 2),
          contact_id: C['บริษัท อิตาเลียน เอสเปรสโซ่ อิมพอร์ต จำกัด'],
        },
        [
          line(MACHINE, 4, { buy: true }),
          line(GRINDER, 5, { buy: true }),
          line(PITCHER, 20, { buy: true }),
        ],
      )
      const eq = await k.doc(
        'bill',
        {
          doc_date: d(m, 2),
          due_date: addDays(d(m, 2), 45),
          contact_id: C['บริษัท อิตาเลียน เอสเปรสโซ่ อิมพอร์ต จำกัด'],
          reference: `IEI-${pad(m)}77`,
        },
        [
          line(MACHINE, 4, { buy: true }),
          line(GRINDER, 5, { buy: true }),
          line(PITCHER, 20, { buy: true }),
        ],
      )
      openBills.push({ id: eq, due: addDays(d(m, 2), 45) })
    }

    // sales: invoices to cafes/hotels, installation with 3% WHT for companies
    const n = 5 + (m % 3)
    for (let i = 0; i < n; i++) {
      const who = customers[(m + i) % customers.length]
      const juristic = !who.startsWith('ร้าน')
      const date = d(m, 4 + i * 5)
      const lines = []
      if (rnd() < 0.55) {
        lines.push(line(MACHINE, 1, { discount: pick([0, 0, 2000, 3500]) }))
        lines.push(line(INSTALL, 1, { wht: juristic ? 3 : 0 }))
      }
      if (rnd() < 0.5) lines.push(line(GRINDER, between(1, 2)))
      lines.push(line(ARABICA, Math.round(between(10, 30) * grow)))
      if (rnd() < 0.5) lines.push(line(ROBUSTA, between(5, 20)))
      if (rnd() < 0.4) lines.push(line(PITCHER, between(2, 6)))
      if (juristic && rnd() < 0.5) lines.push(line(MAINT, 1, { wht: 3 }))
      const term = who.includes('มหาวิทยาลัย')
        ? 60
        : who.includes('ดอยช้าง')
          ? 45
          : who.startsWith('ร้าน')
            ? 15
            : 30
      const id = await k.doc(
        'invoice',
        { doc_date: date, due_date: addDays(date, term), contact_id: C[who] },
        lines,
      )
      openSales.push({ id, due: addDays(date, term) })
      if ((m === LAST_FULL - 2 && i === 0) || (m === LAST_FULL - 3 && i === 1)) keepOverdue.add(id)
    }
    // a quotation every month (the next deal)
    await k.doc(
      'quotation',
      { doc_date: d(m, 20), due_date: addDays(d(m, 20), 15), contact_id: C[pick(customers)] },
      [line(MACHINE, 2, { discount: 5000 }), line(INSTALL, 2)],
    )
    // walk-in cash sales of beans
    for (const day of [14, 26]) {
      await k.doc(
        'cash_sale',
        { doc_date: d(m, day), payment_account_id: day === 14 ? CASH : BANK },
        [line(ARABICA, between(4, 12)), line(PITCHER, between(1, 3))],
      )
    }

    // running costs
    const rent = await k.doc(
      'bill',
      {
        doc_date: d(m, 1),
        due_date: d(m, 5),
        contact_id: C['นายประเสริฐ มั่นคง (เจ้าของอาคาร)'],
        vat_mode: 'none',
        reference: `ค่าเช่า ${pad(m)}/${YEAR}`,
      },
      [expenseLine(k.acc('5220'), 'ค่าเช่าโกดังและหน้าร้าน', 28000, 5, 'rent')],
    )
    await k.settle('paid', d(m, 5), [rent], BANK)
    if (m % 2 === 0) {
      const design = await k.doc(
        'bill',
        {
          doc_date: d(m, 9),
          due_date: d(m, 16),
          contact_id: C['นางสาวนิชา ออกแบบดี (ฟรีแลนซ์)'],
          vat_mode: 'none',
        },
        [expenseLine(k.acc('5255'), 'ออกแบบสื่อโปรโมชันโซเชียล', 12000, 3, 'service')],
      )
      await k.settle('paid', d(m, 16), [design], BANK)
    }
    if (m % 3 === 0) {
      const ads = await k.doc(
        'bill',
        { doc_date: d(m, 10), due_date: d(m, 25), contact_id: C['บริษัท ดิจิทัล แอด มีเดีย จำกัด'] },
        [expenseLine(k.acc('5255'), 'โฆษณา Facebook/Google ไตรมาส', 45000, 2, 'advertising')],
      )
      await k.settle('paid', d(m, 25), [ads], BANK)
    }
    const ship = await k.doc(
      'bill',
      { doc_date: d(m, 27), due_date: d(m, 28), contact_id: C['บริษัท ส่งไว โลจิสติกส์ จำกัด'] },
      [expenseLine(k.acc('5290'), 'ค่าขนส่งสินค้าถึงลูกค้า', between(6000, 11000), 1, 'transport')],
    )
    await k.settle('paid', d(m, 28), [ship], BANK)
    const accFee = await k.doc(
      'bill',
      { doc_date: d(m, 25), due_date: d(m, 28), contact_id: C['สำนักงานบัญชี ตรงเวลา'] },
      [expenseLine(k.acc('5265'), 'ค่าทำบัญชีรายเดือน', 8000, 3, 'service')],
    )
    await k.settle('paid', d(m, 28), [accFee], BANK)
    await k.doc(
      'cash_purchase',
      { doc_date: d(m, 18), payment_account_id: BANK, reference: `MEA-${pad(m)}` },
      [expenseLine(k.acc('5230'), 'ค่าไฟฟ้า', between(5200, 7800))],
    )
    await k.doc(
      'cash_purchase',
      { doc_date: d(m, 19), payment_account_id: BANK, reference: `AIS-${pad(m)}` },
      [expenseLine(k.acc('5240'), 'ค่าอินเทอร์เน็ตและโทรศัพท์', 1890)],
    )
    await k.doc(
      'cash_purchase',
      { doc_date: d(m, 22), payment_account_id: CASH, vat_mode: 'inclusive' },
      [expenseLine(k.acc('5250'), 'วัสดุสิ้นเปลืองสำนักงาน', between(600, 1800))],
    )
    // payroll and social security (general journal)
    await k.journal(d(m, 28), `เงินเดือนพนักงาน ${pad(m)}/${YEAR}`, [
      ['5210', 85000, 0, 'เงินเดือนพนักงาน 4 คน'],
      ['5211', 2250, 0, 'ประกันสังคมส่วนนายจ้าง'],
      ['2160', 0, 4500, 'ประกันสังคมค้างจ่าย (ลูกจ้าง+นายจ้าง)'],
      ['1121', 0, 82750, 'โอนเงินเดือนสุทธิ'],
    ])
    if (m > 1) {
      await k.journal(d(m, 15), `นำส่งประกันสังคม ${pad(m - 1)}/${YEAR}`, [
        ['2160', 4500, 0],
        ['1121', 0, 4500],
      ])
    }
    const fee = between(80, 260)
    await k.journal(d(m, 30), 'ค่าธรรมเนียมธนาคาร', [
      ['5260', fee, 0],
      ['1121', 0, fee],
    ])
    // monthly depreciation
    await rpc('run_depreciation', { p_company_id: cid, p_month: d(m, 1) })
  }

  // a return: customer sends back a grinder (credit note, back into stock)
  const gl = must(
    await sb
      .from('document_lines')
      .select('document_id, documents!inner(id, contact_id, doc_date, type, status)')
      .eq('product_id', GRINDER.id)
      .eq('documents.type', 'invoice')
      .eq('documents.status', 'posted')
      .gte('documents.doc_date', d(LAST_FULL - 2, 1))
      .limit(1),
    'invoice for credit note',
  )
  const lastInv = gl[0].documents
  await k.doc(
    'credit_note',
    {
      doc_date: d(LAST_FULL, 6),
      contact_id: lastInv.contact_id,
      ref_document_id: lastInv.id,
      restock: true,
      notes: 'ลูกค้าคืนสินค้า เครื่องบดมีตำหนิ',
    },
    [line(GRINDER, 1)],
  )
  // stock count: two bags of beans damaged
  await rpc('post_stock_adjustment', {
    p_payload: {
      company_id: cid,
      adj_date: d(LAST_FULL - 2, 30),
      kind: 'damage',
      notes: 'ถุงรั่ว ความชื้นเข้า',
      lines: [{ product_id: ARABICA.id, qty: -2 }],
    },
  })

  // current month: drafts and a few documents up to today (shows on the period-close checklist)
  const day = Math.max(1, Math.min(today.getUTCDate(), 28))
  await k.doc(
    'invoice',
    {
      doc_date: d(THIS_MONTH, 1),
      due_date: addDays(d(THIS_MONTH, 1), 30),
      contact_id: C[customers[0]],
    },
    [line(ARABICA, 30), line(MAINT, 1, { wht: 3 })],
  )
  await k.doc(
    'invoice',
    {
      doc_date: d(THIS_MONTH, day),
      due_date: addDays(d(THIS_MONTH, day), 30),
      contact_id: C[customers[1]],
    },
    [line(MACHINE, 1), line(INSTALL, 1, { wht: 3 })],
    { post: false },
  )
  await k.doc(
    'bill',
    {
      doc_date: d(THIS_MONTH, 1),
      due_date: d(THIS_MONTH, 5),
      contact_id: C['นายประเสริฐ มั่นคง (เจ้าของอาคาร)'],
      vat_mode: 'none',
    },
    [expenseLine(k.acc('5220'), 'ค่าเช่าโกดังและหน้าร้าน', 28000, 5, 'rent')],
    { post: false },
  )
  await k.doc(
    'quotation',
    {
      doc_date: d(THIS_MONTH, day),
      due_date: addDays(d(THIS_MONTH, day), 30),
      contact_id: C[customers[5]],
    },
    [line(MACHINE, 3, { discount: 9000 }), line(GRINDER, 3), line(INSTALL, 3)],
    { post: false },
  )

  // VAT returns filed for every complete month except the last one
  for (let m = 1; m < LAST_FULL; m++) {
    const r = await sb.rpc('file_vat_return', { p_company_id: cid, p_month: d(m, 1) })
    if (r.error?.message === 'VAT_EXCESS_CHOICE_REQUIRED') {
      await rpc('file_vat_return', {
        p_company_id: cid,
        p_month: d(m, 1),
        p_excess_choice: 'carry',
      })
    } else must(r, `file_vat_return ${m}`)
  }

  // bank statement for the last complete month: mirror the ledger, add interest and one stray fee
  const from = d(LAST_FULL, 1)
  const to = d(LAST_FULL, 31)
  const jl = must(
    await sb
      .from('journal_lines')
      .select('debit, credit, description, journal_entries!inner(entry_date)')
      .eq('account_id', BANK)
      .gte('journal_entries.entry_date', from)
      .lte('journal_entries.entry_date', to),
    'bank lines',
  )
  const lines = jl
    .map((l) => ({
      txn_date: l.journal_entries.entry_date,
      description: (l.description || 'TRANSFER').slice(0, 60),
      amount: Math.round((Number(l.debit) - Number(l.credit)) * 100) / 100,
    }))
    .filter((l) => l.amount !== 0)
    .sort((a, b) => a.txn_date.localeCompare(b.txn_date))
  lines.push({ txn_date: to, description: 'INTEREST CREDIT', amount: 412.35 })
  lines.push({ txn_date: to, description: 'SMS ALERT FEE', amount: -40 })
  await rpc('import_bank_statement', {
    p_bank_account_id: bankId,
    p_file_name: `kbank-${YEAR}${pad(LAST_FULL)}.csv`,
    p_lines: lines,
  })
  const sugg = await rpc('bank_match_suggestions', { p_bank_account_id: bankId })
  for (const s of sugg) {
    await sb.rpc('match_bank_line', {
      p_statement_line_id: s.statement_line_id,
      p_journal_line_ids: [s.journal_line_id],
    })
  }
  const fee = must(
    await sb
      .from('bank_statement_lines')
      .select('id')
      .eq('bank_account_id', bankId)
      .eq('description', 'SMS ALERT FEE')
      .single(),
    'fee line',
  )
  await rpc('create_bank_adjustment', {
    p_statement_line_id: fee.id,
    p_account_id: k.acc('5260'),
    p_memo: 'ค่าแจ้งเตือน SMS',
  })
  // the interest line is left for the user to try "บันทึกปรับปรุง" themselves

  // close the books up to three months ago (the latest months stay open to explore)
  for (let m = 1; m <= LAST_FULL - 2; m++)
    await rpc('close_period', { p_company_id: cid, p_month: d(m, 1) })

  // OCR: a key for the desktop connector, bills read and waiting for review, one in the queue
  await seedOcr(cid)
  return cid
}

// ================================================================ OCR inbox
async function seedOcr(cid) {
  const key = await rpc('create_ocr_agent_key', { p_company_id: cid, p_name: 'คอมพิวเตอร์ฝ่ายบัญชี' })
  const auth = must(await admin.rpc('ocr_agent_auth', { p_key: key }), 'agent auth')
  const keyId = auth.key_id
  for (const name of ['tax-invoice', 'service-wht', 'receipt-no-vat']) {
    const pdf = readFileSync(new URL(`../tools/ocr-connector/samples/${name}.pdf`, import.meta.url))
    const result = JSON.parse(
      readFileSync(new URL(`../samples/ocr/${name}.json`, import.meta.url), 'utf8'),
    )
    const path = `${cid}/${crypto.randomUUID()}.pdf`
    must(
      await sb.storage.from('ocr-files').upload(path, pdf, { contentType: 'application/pdf' }),
      'ocr upload',
    )
    const sha = createHash('sha256').update(pdf).digest('hex')
    const job = must(
      await admin.rpc('ocr_agent_create_job', {
        p_key_id: keyId,
        p_storage_path: path,
        p_file_name: `${name}.pdf`,
        p_mime: 'application/pdf',
        p_size: pdf.length,
        p_sha256: sha,
      }),
      'ocr job',
    )
    const claimed = must(
      await admin.rpc('ocr_agent_claim', { p_key_id: keyId, p_limit: 5 }),
      'claim',
    )
    void claimed
    must(
      await admin.rpc('ocr_agent_submit', {
        p_key_id: keyId,
        p_job_id: job.job_id ?? job.id,
        p_raw: { source: 'demo' },
        p_result: result,
        p_error: null,
      }),
      'ocr submit',
    )
  }
  // a phone photo still waiting for the connector
  const pdf = readFileSync(
    new URL('../tools/ocr-connector/samples/tax-invoice.pdf', import.meta.url),
  )
  const extra = Buffer.concat([pdf, Buffer.from(`\n%demo-${Date.now()}\n`)])
  const path = `${cid}/${crypto.randomUUID()}.pdf`
  must(
    await sb.storage.from('ocr-files').upload(path, extra, { contentType: 'application/pdf' }),
    'ocr upload 2',
  )
  await rpc('create_ocr_job', {
    p_company_id: cid,
    p_storage_path: path,
    p_file_name: 'บิลค่าขนส่ง-ถ่ายจากมือถือ.pdf',
    p_mime: 'application/pdf',
    p_size: extra.length,
    p_sha256: createHash('sha256').update(extra).digest('hex'),
    p_source: 'mobile',
  })
}

// ================================================================ company B — small design studio, no VAT
async function seedStudio() {
  const cid = await rpc('create_company', {
    p_name: 'ฟินอร่า ครีเอทีฟ สตูดิโอ (บุคคลธรรมดา)',
    p_business_type: 'service',
    p_vat_registered: false,
    p_vat_rate: 7,
    p_tax_id: taxId('110170012345'),
    p_address: '45 ซอยอารีย์ 2 แขวงพญาไท เขตพญาไท กรุงเทพฯ 10400',
  })
  const k = companyKit(cid)
  await k.loadAccounts()
  const BANK = k.acc('1120')
  const C = await k.contacts(
    [
      {
        name: 'บริษัท บ้านกาแฟ เทรดดิ้ง จำกัด',
        contact_type: 'customer',
        entity_type: 'juristic',
        tax_id: taxId('010555812345'),
        credit_term_days: 15,
      },
      {
        name: 'บริษัท สยาม บิวตี้ จำกัด',
        contact_type: 'customer',
        entity_type: 'juristic',
        tax_id: taxId('010556311111'),
        credit_term_days: 30,
      },
      {
        name: 'บริษัท คลาวด์โฮสต์ จำกัด',
        contact_type: 'vendor',
        entity_type: 'juristic',
        tax_id: taxId('010556422222'),
        credit_term_days: 0,
      },
    ].map((c) => ({ email: null, ...c })),
  )
  const P = await k.products([
    { name: 'ออกแบบโลโก้และ CI', kind: 'service', sale_price: 25000, wht_income_type: 'service' },
    { name: 'ดูแลเพจโซเชียลรายเดือน', kind: 'service', sale_price: 12000, wht_income_type: 'service' },
  ])
  await k.journal(d(1, 1), 'เงินลงทุนเริ่มต้น', [
    ['1120', 150000, 0],
    ['3100', 0, 150000],
  ])
  for (let m = 1; m <= LAST_FULL; m++) {
    const who = m % 2 ? 'บริษัท บ้านกาแฟ เทรดดิ้ง จำกัด' : 'บริษัท สยาม บิวตี้ จำกัด'
    const lines = [line(P['ดูแลเพจโซเชียลรายเดือน'], 1, { wht: 3 })]
    if (m % 4 === 1) lines.push(line(P['ออกแบบโลโก้และ CI'], 1, { wht: 3 }))
    const inv = await k.doc(
      'invoice',
      { doc_date: d(m, 5), due_date: addDays(d(m, 5), 30), contact_id: C[who], vat_mode: 'none' },
      lines.map((l) => ({ ...l, vat_type: 'exempt' })),
    )
    if (m < LAST_FULL) await k.settle('received', addDays(d(m, 5), 25), [inv], BANK)
    await k.doc(
      'cash_purchase',
      {
        doc_date: d(m, 10),
        payment_account_id: BANK,
        contact_id: C['บริษัท คลาวด์โฮสต์ จำกัด'],
        vat_mode: 'none',
      },
      [expenseLine(k.acc('5240'), 'ค่าโปรแกรมออกแบบและคลาวด์', 2400)],
    )
  }
  return cid
}

// ================================================================ run
await login()
const a = await seedTrading()
console.log('company A', a)
const b = await seedStudio()
console.log('company B', b)
const counts = await sb.from('documents').select('id', { count: 'exact', head: true })
console.log('done', { documents: counts.count ?? counts, email: EMAIL })
