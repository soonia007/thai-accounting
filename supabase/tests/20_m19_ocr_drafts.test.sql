-- M19: OCR result → checks → draft document. Run: npm run db:test
-- Company 0105557000011 (VAT 7%). Known vendor 0105557000029 (credit 30 days).
begin;
select plan(25);

create schema tests;
create procedure tests.login(p_email text) language plpgsql as $$
declare v_id uuid;
begin
  reset role;
  select id into v_id from auth.users where email = p_email;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_id, 'email', p_email, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;
grant usage on schema tests to authenticated, service_role;
grant execute on procedure tests.login(text) to authenticated, service_role;

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'owner@m19.test', '{}', now(), now()),
       (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'other@m19.test', '{}', now(), now());

call tests.login('owner@m19.test');
do $$
declare v_co uuid;
begin
  v_co := public.create_company('M19 Co', 'trading', '0105557000011', '00000', null, null, true, 7);
  perform set_config('test.co', v_co::text, false);
  perform set_config('test.key', public.create_ocr_agent_key(v_co, 'PC'), false);
  insert into public.contacts (company_id, code, name, contact_type, entity_type, tax_id, credit_term_days)
    values (v_co, '', 'Known Supplier Co', 'vendor', 'juristic', '0105557000029', 30);
  insert into public.products (company_id, code, name, kind, purchase_price, track_stock)
    values (v_co, '', 'Coffee beans 1kg', 'product', 400, true);
end $$;

reset role;
-- base result: tax invoice, 2 lines, 1,000 + 70 VAT, from the known vendor, made out to us
create function tests.base() returns jsonb language sql as $$ select '{
  "schema_version":"1","document_type":"tax_invoice","document_number":"INV-001",
  "issue_date":"2026-11-10","due_date":null,
  "seller":{"name":"Known Supplier Co","tax_id":"0105557000029","branch":"สำนักงานใหญ่","address":null},
  "buyer":{"name":"M19 Co","tax_id":"0105557000011","branch":null,"address":null},
  "lines":[{"description":"Coffee beans 1kg","qty":2,"unit_price":400,"amount":800},
           {"description":"Delivery","qty":1,"unit_price":200,"amount":200}],
  "subtotal":1000,"discount":null,"vat_rate":7,"vat_amount":70,"wht_rate":null,"wht_amount":null,
  "total":1070,"currency":"THB","confidence":{"total":0.99,"seller.name":0.6},
  "source_file":{"name":"x.pdf","sha256":null,"pages":1}}'::jsonb $$;

-- the connector sends a file and its result (as the Edge Function, service role)
create function tests.submit(p_patch jsonb) returns uuid language plpgsql as $$
declare v_key uuid; v_job jsonb;
begin
  v_key := (public.ocr_agent_auth(current_setting('test.key')) ->> 'key_id')::uuid;
  v_job := public.ocr_agent_create_job(v_key, current_setting('test.co') || '/' || gen_random_uuid() || '.pdf',
    'bill.pdf', 'application/pdf', 10, md5(random()::text));
  perform public.ocr_agent_submit(v_key, (v_job ->> 'id')::uuid, '{}', tests.base() || p_patch, null);
  return (v_job ->> 'id')::uuid;
end $$;
create function tests.codes(p_job uuid) returns text[] language sql as $$
  select coalesce(array_agg(x ->> 'code' order by x ->> 'code'), '{}')
  from public.ocr_jobs j, jsonb_array_elements(j.validation) x where j.id = p_job $$;
create function tests.doc(p_job uuid) returns public.documents language sql as $$
  select d.* from public.documents d join public.ocr_jobs j on j.document_id = d.id where j.id = p_job $$;
grant execute on all functions in schema tests to authenticated, service_role;

reset role;
set local role service_role;
do $$ begin
  perform set_config('test.j1', tests.submit('{}')::text, false);
  perform set_config('test.j2', tests.submit('{"document_number":"INV-002","total":1100}')::text, false);
  perform set_config('test.j3', tests.submit('{"document_number":"INV-003","vat_amount":80,"total":1080}')::text, false);
  perform set_config('test.j4', tests.submit('{"document_number":"INV-004","seller":{"name":"Bad Id","tax_id":"0105557000020"}}')::text, false);
  perform set_config('test.j5', tests.submit('{"document_number":"INV-005","issue_date":"2099-01-01"}')::text, false);
  perform set_config('test.j6', tests.submit('{}')::text, false);
  perform set_config('test.j7', tests.submit('{"document_type":"tax_invoice_receipt","document_number":"RC-7","wht_rate":3,"wht_amount":30}')::text, false);
  perform set_config('test.j8', tests.submit('{"document_number":"N-8","seller":{"name":"New Vendor Ltd","tax_id":"0105557000037","branch":null,"address":"1 Rd"}}')::text, false);
  perform set_config('test.j9', tests.submit('{"document_number":"S-9","seller":{"name":"M19 Co","tax_id":"0105557000011"},"buyer":{"name":"Known Supplier Co","tax_id":"0105557000029"}}')::text, false);
  perform set_config('test.j10', tests.submit('{"document_type":"credit_note","document_number":"CN-10"}')::text, false);
end $$;

-- a clean tax invoice → bill draft, matched to the vendor, never posted
select is((tests.doc(current_setting('test.j1')::uuid)).type::text, 'bill', 'tax invoice becomes a bill');
select is((tests.doc(current_setting('test.j1')::uuid)).status::text, 'draft', 'only a draft — nothing posted');
select is((tests.doc(current_setting('test.j1')::uuid)).total, 1070.00, 'same total as the paper');
select is((tests.doc(current_setting('test.j1')::uuid)).source::text, 'ocr', 'marked as coming from OCR');
select is((tests.doc(current_setting('test.j1')::uuid)).due_date, '2026-12-10'::date, 'due date from the vendor''s 30 days');
select is((tests.doc(current_setting('test.j1')::uuid)).tax_invoice_no, 'INV-001', 'vendor tax invoice number kept for input VAT');
select ok((tests.doc(current_setting('test.j1')::uuid)).contact_id is not null, 'vendor matched by tax id');
select is((select count(*)::int from public.document_lines l join public.ocr_jobs j on j.document_id = l.document_id
  where j.id = current_setting('test.j1')::uuid and l.product_id is not null), 1, 'product matched by name');
select is((select a.bucket from public.attachments a join public.ocr_jobs j on j.document_id = a.document_id
  where j.id = current_setting('test.j1')::uuid), 'ocr-files', 'original file attached');
select is(tests.codes(current_setting('test.j1')::uuid), '{ACCOUNT_DEFAULT,LOW_CONFIDENCE}',
  'only: one line on the default account, one unsure field');

-- the checks
select ok('TOTAL_MISMATCH' = any(tests.codes(current_setting('test.j2')::uuid)), 'lines + VAT ≠ total');
select ok('VAT_MISMATCH' = any(tests.codes(current_setting('test.j3')::uuid)), 'VAT ≠ base × rate');
select ok('TAX_ID_INVALID' = any(tests.codes(current_setting('test.j4')::uuid)), 'tax id checksum');
select ok('DATE_IN_FUTURE' = any(tests.codes(current_setting('test.j5')::uuid)), 'date in the future');
select ok('DUPLICATE_DOCUMENT' = any(tests.codes(current_setting('test.j6')::uuid)), 'same vendor + number + total = duplicate');

-- paid on the spot → cash purchase from cash; WHT on the lines
select is((tests.doc(current_setting('test.j7')::uuid)).type::text, 'cash_purchase', 'receipt becomes a cash purchase');
select is((tests.doc(current_setting('test.j7')::uuid)).wht_total, 30.00, 'WHT 3% from the paper');

-- unknown vendor → suggestion, then the contact is created from the OCR data
select ok('CONTACT_NEW' = any(tests.codes(current_setting('test.j8')::uuid)), 'unknown vendor suggested');
call tests.login('owner@m19.test');
select lives_ok(format($$ select public.create_contact_from_ocr(%L) $$, current_setting('test.j8')), 'create the contact');
select is((select c.name from public.contacts c join public.documents d on d.contact_id = c.id
  join public.ocr_jobs j on j.document_id = d.id where j.id = current_setting('test.j8')::uuid),
  'New Vendor Ltd', 'draft now has the new vendor');

-- the vendor's tax id was misread: the contact is still created (without it) and used on the draft
do $$ begin perform public.create_contact_from_ocr(current_setting('test.j4')::uuid); end $$;
select is((select c.name || '/' || coalesce(c.tax_id, '-') from public.contacts c join public.documents d on d.contact_id = c.id
  join public.ocr_jobs j on j.document_id = d.id where j.id = current_setting('test.j4')::uuid),
  'Bad Id/-', 'misread tax id: vendor added without it and put on the draft');

-- we are the seller → invoice; credit note → no draft
select is((tests.doc(current_setting('test.j9')::uuid)).type::text, 'invoice', 'our own tax invoice becomes an invoice');
select is((select document_id from public.ocr_jobs where id = current_setting('test.j10')::uuid), null,
  'credit notes are not drafted');

-- locked period, then the outsider
reset role;
update public.companies set locked_through = '2026-11-30' where id = current_setting('test.co')::uuid;
call tests.login('owner@m19.test');
select ok(exists(select 1 from jsonb_array_elements(public.reprocess_ocr_job(current_setting('test.j1')::uuid)) x
  where x ->> 'code' = 'DATE_IN_LOCKED_PERIOD'), 'date in a closed month');
call tests.login('other@m19.test');
select throws_ok(format($$ select public.reprocess_ocr_job(%L) $$, current_setting('test.j1')), '42501', null,
  'outsiders cannot touch the job');

select * from finish();
rollback;
