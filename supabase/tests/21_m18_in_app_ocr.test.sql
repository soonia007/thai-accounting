-- M18+: bills read inside the app (no connector). Run: npm run db:test
begin;
select plan(9);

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
grant usage on schema tests to authenticated;
grant execute on procedure tests.login(text) to authenticated;

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'owner@inapp.test', '{}', now(), now()),
       (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'other@inapp.test', '{}', now(), now());

call tests.login('owner@inapp.test');
do $$
declare v_co uuid;
begin
  v_co := public.create_company('In-app Co', 'service', '0105557000011', '00000', null, null, true, 7);
  perform set_config('test.co', v_co::text, false);
  perform set_config('test.j', public.create_ocr_job(v_co, v_co || '/a.pdf', 'a.pdf', 'application/pdf', 10,
    'aa', 'web', true)::text, false);
  perform set_config('test.q', public.create_ocr_job(v_co, v_co || '/b.pdf', 'b.pdf', 'application/pdf', 10,
    'bb', 'mobile')::text, false);
end $$;

select is((select status::text from public.ocr_jobs where id = current_setting('test.j')::uuid), 'processing',
  'read in the app: not handed to a connector');
select is((select status::text from public.ocr_jobs where id = current_setting('test.q')::uuid), 'queued',
  'without it the job waits for a connector, as before');

select is(public.submit_ocr_result(current_setting('test.j')::uuid, '{"engine":"pdfstruct-ts"}', '{
  "schema_version":"1","document_type":"tax_invoice","document_number":"A-1","issue_date":"2026-11-10",
  "seller":{"name":"Vendor","tax_id":"0105557000029"},"buyer":{"name":"In-app Co","tax_id":"0105557000011"},
  "lines":[{"description":"Paper","qty":1,"unit_price":100,"amount":100}],
  "subtotal":100,"vat_rate":7,"vat_amount":7,"total":107,"confidence":{},"source_file":{"name":"a.pdf"}}',
  null) ->> 'status', 'needs_review', 'the app''s result is stored');
select is((select d.total from public.documents d join public.ocr_jobs j on j.document_id = d.id
  where j.id = current_setting('test.j')::uuid), 107.00, 'and becomes a draft (M19), like a connector''s');
select throws_ok(format($$ select public.submit_ocr_result(%L, '{}', '{"schema_version":"1"}', null) $$,
  current_setting('test.j')), 'P0001', 'OCR_JOB_DONE', 'a finished job is not overwritten');

-- a queued file read in the app later, and one that could not be read
select lives_ok(format($$ select public.start_ocr_in_app(%L) $$, current_setting('test.q')), 'start reading a queued file');
select throws_ok(format($$ select public.start_ocr_in_app(%L) $$, current_setting('test.q')), 'P0001', 'OCR_JOB_BUSY',
  'not twice at the same time');
select is(public.submit_ocr_result(current_setting('test.q')::uuid, null, null, 'IMAGE_UNREADABLE') ->> 'status',
  'failed', 'an unreadable file is marked failed');

call tests.login('other@inapp.test');
select throws_ok(format($$ select public.start_ocr_in_app(%L) $$, current_setting('test.q')), '42501', null,
  'outsiders cannot read the company''s files');

select * from finish();
rollback;
