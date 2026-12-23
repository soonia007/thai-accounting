-- M19: check what OCR read, then turn it into a draft document (never posted on its own).
--
-- Decisions (D22, owner 2026-12-23):
-- * runs automatically when a result arrives (and again on request);
-- * purchase side: receipt / tax invoice-receipt / cash bill = already paid → cash purchase paid
--   from cash (1110); tax invoice / invoice / other = not paid yet → bill with a due date;
-- * lines with no matching product go to 5290 ค่าใช้จ่ายเบ็ดเตล็ด (flagged for review);
-- * WHT read on the paper is put on every line, income type "service";
-- * sale side (we are the seller): invoice, or cash sale for receipts;
-- * credit/debit notes are not drafted (they need the original document).
-- The draft is saved with save_document, as the person who sent the file, so it gets exactly the
-- same calculation and rules as one typed in by hand.

alter table public.ocr_jobs
  add column validation jsonb not null default '[]',
  add column direction text check (direction in ('purchase', 'sale')),
  add column contact_id uuid,
  add column processed_at timestamptz,
  add foreign key (company_id, contact_id) references public.contacts (company_id, id) on delete set null (contact_id);

-- the original OCR file is attached to its draft without copying it
alter table public.attachments
  add column bucket text not null default 'attachments' check (bucket in ('attachments', 'ocr-files'));

-- ---------------------------------------------------------------------------
-- checks
-- ---------------------------------------------------------------------------
create or replace function private.ocr_issue(p_code text, p_severity text, p_field text default null,
  p_detail jsonb default null)
returns jsonb
language sql
immutable
as $$
  select jsonb_strip_nulls(jsonb_build_object('code', p_code, 'severity', p_severity, 'field', p_field,
    'detail', p_detail))
$$;

-- p_result is contract v1. Returns a list of {code, severity: error|warning|info, field, detail}.
create or replace function private.ocr_validate(p_company_id uuid, p_job_id uuid, p_result jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  co public.companies;
  v_issues jsonb := '[]';
  v_lines jsonb := coalesce(p_result -> 'lines', '[]');
  v_n int := greatest(jsonb_array_length(coalesce(p_result -> 'lines', '[]')), 1);
  v_tol numeric;
  v_sum numeric;
  v_base numeric;
  v_disc numeric := coalesce((p_result ->> 'discount')::numeric, 0);
  v_vat numeric := (p_result ->> 'vat_amount')::numeric;
  v_rate numeric := (p_result ->> 'vat_rate')::numeric;
  v_total numeric := (p_result ->> 'total')::numeric;
  v_date date := nullif(p_result ->> 'issue_date', '')::date;
  v_seller text := p_result #>> '{seller,tax_id}';
  v_buyer text := p_result #>> '{buyer,tax_id}';
  v_number text := nullif(trim(p_result ->> 'document_number'), '');
  v_dup uuid;
  v_threshold numeric;
  k text;
  c numeric;
begin
  select * into co from public.companies where id = p_company_id;
  v_tol := 0.01 * v_n;

  -- amounts: lines − discount + VAT = total; VAT = base × rate
  if v_total is null then
    v_issues := v_issues || private.ocr_issue('TOTAL_MISSING', 'error', 'total');
  end if;
  if jsonb_array_length(v_lines) > 0 then
    select sum((l ->> 'amount')::numeric) into v_sum from jsonb_array_elements(v_lines) l;
  else
    v_sum := (p_result ->> 'subtotal')::numeric;
  end if;
  v_base := coalesce(v_sum, 0) - v_disc;
  if v_total is not null and v_sum is not null and abs(v_base + coalesce(v_vat, 0) - v_total) > v_tol then
    v_issues := v_issues || private.ocr_issue('TOTAL_MISMATCH', 'error', 'total',
      jsonb_build_object('lines', v_sum, 'discount', v_disc, 'vat', coalesce(v_vat, 0),
                         'expected', round(v_base + coalesce(v_vat, 0), 2), 'read', v_total));
  end if;
  if coalesce(v_vat, 0) <> 0 and v_rate is not null
     and abs(round(v_base * v_rate / 100, 2) - v_vat) > v_tol then
    v_issues := v_issues || private.ocr_issue('VAT_MISMATCH', 'error', 'vat_amount',
      jsonb_build_object('base', v_base, 'rate', v_rate, 'expected', round(v_base * v_rate / 100, 2), 'read', v_vat));
  end if;
  if coalesce(v_vat, 0) <> 0 and v_rate is not null and co.vat_registered and v_rate <> co.vat_rate then
    v_issues := v_issues || private.ocr_issue('VAT_RATE_DIFFERENT', 'warning', 'vat_rate',
      jsonb_build_object('read', v_rate, 'company', co.vat_rate));
  end if;

  -- tax ids
  if v_seller is not null and not public.is_valid_thai_tax_id(v_seller) then
    v_issues := v_issues || private.ocr_issue('TAX_ID_INVALID', 'error', 'seller.tax_id', to_jsonb(v_seller));
  end if;
  if v_buyer is not null and not public.is_valid_thai_tax_id(v_buyer) then
    v_issues := v_issues || private.ocr_issue('TAX_ID_INVALID', 'error', 'buyer.tax_id', to_jsonb(v_buyer));
  end if;
  if co.tax_id is not null and v_buyer is not null and v_seller is distinct from co.tax_id
     and v_buyer <> co.tax_id then
    -- a tax invoice made out to someone else: its input VAT cannot be claimed
    v_issues := v_issues || private.ocr_issue('BUYER_NOT_COMPANY', 'warning', 'buyer.tax_id', to_jsonb(v_buyer));
  end if;
  if coalesce(v_vat, 0) <> 0 and v_seller is null then
    v_issues := v_issues || private.ocr_issue('SELLER_TAX_ID_MISSING', 'warning', 'seller.tax_id');
  end if;

  -- date
  if v_date is null then
    v_issues := v_issues || private.ocr_issue('DATE_MISSING', 'error', 'issue_date');
  elsif v_date > (now() at time zone 'Asia/Bangkok')::date then
    v_issues := v_issues || private.ocr_issue('DATE_IN_FUTURE', 'error', 'issue_date', to_jsonb(v_date));
  elsif co.locked_through is not null and v_date <= co.locked_through then
    v_issues := v_issues || private.ocr_issue('DATE_IN_LOCKED_PERIOD', 'error', 'issue_date',
      jsonb_build_object('date', v_date, 'locked_through', co.locked_through));
  end if;

  -- duplicate: same seller tax id + document number + total, already in the books or in another job
  if v_number is not null and v_total is not null then
    select d.id into v_dup
    from public.documents d
    join public.contacts ct on ct.id = d.contact_id
    where d.company_id = p_company_id and d.status <> 'voided' and d.total = v_total
      and coalesce(ct.tax_id, '') = coalesce(v_seller, '')
      and v_number in (coalesce(d.reference, ''), coalesce(d.tax_invoice_no, ''), d.number)
      and d.id is distinct from (select document_id from public.ocr_jobs where id = p_job_id)
    limit 1;
    if v_dup is not null then
      v_issues := v_issues || private.ocr_issue('DUPLICATE_DOCUMENT', 'error', 'document_number',
        jsonb_build_object('document_id', v_dup));
    else
      select j.id into v_dup
      from public.ocr_jobs j
      where j.company_id = p_company_id and j.id <> p_job_id and j.status <> 'failed'
        and j.result ->> 'document_number' = v_number
        and (j.result ->> 'total')::numeric = v_total
        and coalesce(j.result #>> '{seller,tax_id}', '') = coalesce(v_seller, '')
        and j.created_at < (select created_at from public.ocr_jobs where id = p_job_id)
      limit 1;
      if v_dup is not null then
        v_issues := v_issues || private.ocr_issue('DUPLICATE_DOCUMENT', 'error', 'document_number',
          jsonb_build_object('job_id', v_dup));
      end if;
    end if;
  end if;

  -- what the OCR program was not sure of
  v_threshold := coalesce(co.ocr_review_threshold, 0.85);
  for k, c in select key, value::numeric from jsonb_each_text(coalesce(p_result -> 'confidence', '{}')) loop
    if c < v_threshold then
      v_issues := v_issues || private.ocr_issue('LOW_CONFIDENCE', 'warning', k, to_jsonb(c));
    end if;
  end loop;
  if jsonb_array_length(v_lines) = 0 then
    v_issues := v_issues || private.ocr_issue('NO_LINES', 'warning', 'lines');
  end if;
  return v_issues;
end;
$$;

-- ---------------------------------------------------------------------------
-- draft
-- ---------------------------------------------------------------------------
create or replace function private.ocr_account(p_company_id uuid, p_code text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$ select id from public.accounts where company_id = p_company_id and code = p_code $$;

-- Validate the job and create (or refresh) its draft. Never raises: a problem is recorded as an issue.
create or replace function private.ocr_process(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.ocr_jobs;
  co public.companies;
  r jsonb;
  v_issues jsonb;
  v_dir text;
  v_type text;
  v_party jsonb;
  v_contact uuid;
  v_paper text;
  v_paid boolean;
  v_vat numeric;
  v_wht numeric;
  v_disc numeric;
  v_sum numeric;
  v_lines jsonb := '[]';
  v_doc jsonb;
  v_doc_id uuid;
  v_status public.document_status;
  v_actor uuid;
  v_old_claims text := current_setting('request.jwt.claims', true);
  v_date date;
  v_due date;
  v_term int;
  v_left numeric;
  v_i int := 0;
  v_n int;
  l jsonb;
  v_amt numeric;
  v_qty numeric;
  v_price numeric;
  v_line_disc numeric;
  v_prod public.products;
  v_err_detail text;
begin
  select * into j from public.ocr_jobs where id = p_job_id for update;
  if j.id is null or j.result is null then
    return '[]';
  end if;
  select * into co from public.companies where id = j.company_id;
  r := j.result;
  v_issues := private.ocr_validate(j.company_id, j.id, r);

  -- which side are we on?
  v_dir := case when co.tax_id is not null and r #>> '{seller,tax_id}' = co.tax_id then 'sale' else 'purchase' end;
  v_party := case when v_dir = 'sale' then r -> 'buyer' else r -> 'seller' end;
  -- a contact the user picked or created for this job wins; otherwise match by tax id
  select id, credit_term_days into v_contact, v_term from public.contacts
  where id = j.contact_id and company_id = j.company_id;
  if v_contact is null and v_party ->> 'tax_id' is not null then
    select id, credit_term_days into v_contact, v_term from public.contacts
    where company_id = j.company_id and tax_id = v_party ->> 'tax_id' and is_active
    order by (coalesce(branch_code, '00000') = '00000') desc, created_at
    limit 1;
  end if;
  if v_contact is null and nullif(trim(v_party ->> 'name'), '') is not null then
    v_issues := v_issues || private.ocr_issue('CONTACT_NEW', 'info', case when v_dir = 'sale' then 'buyer' else 'seller' end,
      jsonb_build_object('name', v_party ->> 'name', 'tax_id', v_party ->> 'tax_id'));
  end if;

  v_paper := coalesce(r ->> 'document_type', 'other');
  v_paid := v_paper in ('receipt', 'tax_invoice_receipt', 'cash_bill');
  if v_paper in ('credit_note', 'debit_note') then
    v_issues := v_issues || private.ocr_issue('NOT_DRAFTED_NOTE', 'info', 'document_type', to_jsonb(v_paper));
    update public.ocr_jobs set validation = v_issues, direction = v_dir, contact_id = v_contact,
      processed_at = now() where id = j.id;
    return v_issues;
  end if;
  v_type := case
    when v_dir = 'sale' and v_paid then 'cash_sale'
    when v_dir = 'sale' then 'invoice'
    when v_paid then 'cash_purchase'
    else 'bill' end;

  -- lines: OCR amounts are before VAT; the document's discount is spread over them
  v_vat := coalesce((r ->> 'vat_amount')::numeric, 0);
  v_wht := coalesce((r ->> 'wht_rate')::numeric, 0);
  v_disc := coalesce((r ->> 'discount')::numeric, 0);
  if jsonb_array_length(coalesce(r -> 'lines', '[]')) = 0 then
    r := jsonb_set(r, '{lines}', jsonb_build_array(jsonb_build_object(
      'description', coalesce('ตามเอกสาร ' || (r ->> 'document_number'), 'ตามเอกสาร'),
      'qty', 1,
      'amount', coalesce((r ->> 'subtotal')::numeric, (r ->> 'total')::numeric - v_vat + v_disc, 0))));
  end if;
  select sum((x ->> 'amount')::numeric), count(*) into v_sum, v_n from jsonb_array_elements(r -> 'lines') x;
  v_left := v_disc;
  for l in select x from jsonb_array_elements(r -> 'lines') x loop
    v_i := v_i + 1;
    v_amt := coalesce((l ->> 'amount')::numeric, 0);
    v_qty := nullif((l ->> 'qty')::numeric, 0);
    v_price := (l ->> 'unit_price')::numeric;
    if v_qty is null or v_price is null or abs(round(v_qty * v_price, 2) - v_amt) > 0.01 then
      v_qty := 1;
      v_price := v_amt;
    end if;
    v_line_disc := case when v_i = v_n then v_left
                        when coalesce(v_sum, 0) = 0 then 0
                        else round(v_disc * v_amt / v_sum, 2) end;
    v_left := v_left - v_line_disc;
    select * into v_prod from public.products
    where company_id = j.company_id and is_active and lower(name) = lower(trim(l ->> 'description')) limit 1;
    v_lines := v_lines || jsonb_build_object(
      'description', left(coalesce(l ->> 'description', ''), 500),
      'product_id', v_prod.id,
      'item_kind', coalesce(v_prod.kind::text, 'service'),
      'qty', v_qty,
      'unit_price', v_price,
      'discount', v_line_disc,
      'vat_type', case when v_vat <> 0 then 'standard' else coalesce(v_prod.vat_type::text, 'standard') end,
      'account_id', case when v_prod.id is null and v_dir = 'purchase' then private.ocr_account(j.company_id, '5290') end,
      'wht_rate', v_wht,
      'wht_income_type', case when v_wht > 0 then coalesce(v_prod.wht_income_type, 'service') end);
    if v_prod.id is null and v_dir = 'purchase' then
      v_issues := v_issues || private.ocr_issue('ACCOUNT_DEFAULT', 'warning', 'lines[' || (v_i - 1) || ']',
        jsonb_build_object('account', '5290'));
    end if;
  end loop;
  -- VAT on the paper but the company is not VAT registered: the VAT is part of the cost
  if v_vat <> 0 and not co.vat_registered then
    v_lines := v_lines || jsonb_build_object('description', 'ภาษีมูลค่าเพิ่ม (ขอคืนไม่ได้)', 'item_kind', 'service',
      'qty', 1, 'unit_price', v_vat, 'discount', 0, 'vat_type', 'standard', 'wht_rate', 0,
      'account_id', case when v_dir = 'purchase' then private.ocr_account(j.company_id, '5290') end);
  end if;

  v_date := coalesce(nullif(r ->> 'issue_date', '')::date, (now() at time zone 'Asia/Bangkok')::date);
  v_due := coalesce(nullif(r ->> 'due_date', '')::date, v_date + coalesce(v_term, 0));
  v_doc := jsonb_strip_nulls(jsonb_build_object(
    'company_id', j.company_id,
    'type', v_type,
    'doc_date', v_date,
    'due_date', case when v_type in ('bill', 'invoice') then greatest(v_due, v_date) end,
    'contact_id', v_contact,
    'vat_mode', case when v_vat <> 0 and co.vat_registered then 'exclusive' else 'none' end,
    'payment_account_id', case when v_paid then private.ocr_account(j.company_id, '1110') end,
    'reference', left(r ->> 'document_number', 60),
    'tax_invoice_no', case when v_dir = 'purchase' and v_vat <> 0 then left(r ->> 'document_number', 60) end,
    'tax_invoice_date', case when v_dir = 'purchase' and v_vat <> 0 then r ->> 'issue_date' end,
    'notes', 'สร้างจาก OCR: ' || j.file_name,
    'source', 'ocr',
    'lines', v_lines));

  -- save as the person who sent the file (or the owner), with the same rules as the form
  v_actor := coalesce(j.created_by,
    (select user_id from public.company_members where company_id = j.company_id and role = 'owner' limit 1));
  if j.document_id is not null then
    select status into v_status from public.documents where id = j.document_id;
  end if;
  begin
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_actor, 'role', 'authenticated')::text, true);
    if j.document_id is null or v_status is null then
      v_doc_id := public.save_document(v_doc);
      insert into public.attachments (company_id, document_id, storage_path, file_name, mime_type, size_bytes,
        created_by, bucket)
      values (j.company_id, v_doc_id, j.storage_path, j.file_name, j.mime_type, j.size_bytes, v_actor, 'ocr-files')
      on conflict (storage_path) do update set document_id = excluded.document_id;
    elsif v_status = 'draft' then
      v_doc_id := public.save_document(v_doc || jsonb_build_object('id', j.document_id));
    else
      v_doc_id := j.document_id; -- already posted or voided: only the checks are refreshed
    end if;
  exception when others then
    get stacked diagnostics v_err_detail = pg_exception_detail;
    v_issues := v_issues || private.ocr_issue('DRAFT_FAILED', 'error', null,
      jsonb_strip_nulls(jsonb_build_object('message', sqlerrm, 'detail', nullif(v_err_detail, ''))));
    v_doc_id := j.document_id;
  end;
  perform set_config('request.jwt.claims', coalesce(v_old_claims, ''), true);

  update public.ocr_jobs set validation = v_issues, direction = v_dir, contact_id = v_contact,
    document_id = v_doc_id, processed_at = now()
  where id = j.id;
  return v_issues;
end;
$$;

-- ---------------------------------------------------------------------------
-- entry points
-- ---------------------------------------------------------------------------

-- The connector's result: as M17, then checks + draft straight away.
create or replace function public.ocr_agent_submit(
  p_key_id uuid, p_job_id uuid, p_raw jsonb, p_result jsonb, p_error text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v_co uuid := (select company_id from public.ocr_agent_keys where id = p_key_id and revoked_at is null);
  v_job public.ocr_jobs;
begin
  if v_co is null then
    raise exception 'OCR_KEY_INVALID' using errcode = 'P0001';
  end if;
  select * into v_job from public.ocr_jobs where id = p_job_id and company_id = v_co for update;
  if v_job.id is null then
    raise exception 'OCR_JOB_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_job.status not in ('queued', 'processing', 'failed') then
    raise exception 'OCR_JOB_DONE' using errcode = 'P0001';
  end if;
  if p_error is null and (p_result is null or p_result ->> 'schema_version' is distinct from '1') then
    raise exception 'OCR_RESULT_INVALID' using errcode = 'P0001';
  end if;
  update public.ocr_jobs set
    status = case when p_error is null then 'needs_review' else 'failed' end::public.ocr_job_status,
    raw_json = p_raw, result = p_result, error = left(p_error, 2000), finished_at = now()
  where id = p_job_id
  returning * into v_job;
  if v_job.status = 'needs_review' then
    perform private.ocr_process(v_job.id);
  end if;
  select * into v_job from public.ocr_jobs where id = p_job_id;
  return jsonb_build_object('id', v_job.id, 'status', v_job.status, 'document_id', v_job.document_id,
    'issues', jsonb_array_length(v_job.validation));
end;
$$;

-- Check again and refresh the draft (e.g. after adding the contact or a product).
create or replace function public.reprocess_ocr_job(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v_co uuid := (select company_id from public.ocr_jobs where id = p_job_id);
begin
  if v_co is null or not private.has_role(v_co, '{owner,admin,accountant,staff}') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if (select status from public.ocr_jobs where id = p_job_id) <> 'needs_review' then
    raise exception 'OCR_JOB_NOT_READY' using errcode = 'P0001';
  end if;
  return private.ocr_process(p_job_id);
end;
$$;

-- "Create this contact": vendor (or customer) from what OCR read, then refresh the draft.
create or replace function public.create_contact_from_ocr(p_job_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.ocr_jobs;
  p jsonb;
  v_id uuid;
  v_branch text;
begin
  select * into j from public.ocr_jobs where id = p_job_id;
  if j.id is null or not private.has_role(j.company_id, '{owner,admin,accountant,staff}') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if j.result is null or j.direction is null then
    raise exception 'OCR_JOB_NOT_READY' using errcode = 'P0001';
  end if;
  p := case when j.direction = 'sale' then j.result -> 'buyer' else j.result -> 'seller' end;
  if nullif(trim(p ->> 'name'), '') is null then
    raise exception 'OCR_PARTY_MISSING' using errcode = 'P0001';
  end if;
  v_branch := coalesce(substring(p ->> 'branch' from '(\d{5})'), '00000');
  if p ->> 'tax_id' is not null then
    select id into v_id from public.contacts
    where company_id = j.company_id and tax_id = p ->> 'tax_id' and branch_code = v_branch;
  end if;
  if v_id is null then
    insert into public.contacts (company_id, code, name, contact_type, entity_type, tax_id, branch_code, address)
    values (j.company_id, '', left(trim(p ->> 'name'), 300),
      (case when j.direction = 'sale' then 'customer' else 'vendor' end)::public.contact_type,
      (case when left(coalesce(p ->> 'tax_id', '0'), 1) = '0' then 'juristic' else 'individual' end)::public.entity_type,
      case when public.is_valid_thai_tax_id(p ->> 'tax_id') then p ->> 'tax_id' end,
      v_branch, p ->> 'address')
    returning id into v_id;
  end if;
  update public.ocr_jobs set contact_id = v_id where id = j.id;
  perform private.ocr_process(j.id);
  return v_id;
end;
$$;

revoke execute on function public.reprocess_ocr_job, public.create_contact_from_ocr from public, anon;
grant execute on function public.reprocess_ocr_job, public.create_contact_from_ocr to authenticated;
revoke execute on function private.ocr_validate, private.ocr_process, private.ocr_issue, private.ocr_account
  from public, anon, authenticated;

-- jobs that were read before M19: check them and make their drafts now
do $$
declare v uuid;
begin
  for v in select id from public.ocr_jobs where status = 'needs_review' and document_id is null order by created_at loop
    perform private.ocr_process(v);
  end loop;
end $$;
