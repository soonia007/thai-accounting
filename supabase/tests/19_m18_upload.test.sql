-- M18 import channels: one duplicate rule for every channel. Run: npm run db:test
begin;
select plan(8);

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
        'owner@up.test', '{}', now(), now()),
       (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'other@up.test', '{}', now(), now());

call tests.login('owner@up.test');
do $$
declare v_co uuid;
begin
  v_co := public.create_company('Upload Co', 'service', null, '00000', null, null, false, 7);
  perform set_config('test.co', v_co::text, false);
  perform set_config('test.job', public.create_ocr_job(v_co, v_co || '/x.jpg', 'bill.jpg', 'image/jpeg', 100,
    'ABCDEF', 'mobile')::text, false);
end;
$$;

select is((select source::text || '/' || file_sha256 from public.ocr_jobs where id = current_setting('test.job')::uuid),
  'mobile/abcdef', 'phone photo queued, hash stored lower-case');
select is(public.find_ocr_duplicate(current_setting('test.co')::uuid, 'abcdef') ->> 'id', current_setting('test.job'),
  'duplicate found before upload');
select is(public.find_ocr_duplicate(current_setting('test.co')::uuid, 'ffff'), null, 'new file is not a duplicate');
select throws_ok(format($$ select public.create_ocr_job(%L, %L, 'b.jpg', 'image/jpeg', 1, 'abcdef', 'web') $$,
  current_setting('test.co'), current_setting('test.co') || '/y.jpg'), 'P0001', 'OCR_DUPLICATE', 'same file refused');
select throws_ok(format($$ select public.create_ocr_job(%L, 'elsewhere/z.pdf', 'z.pdf', 'application/pdf', 1) $$,
  current_setting('test.co')), 'P0001', 'OCR_PATH_INVALID', 'file must sit in the company folder');

-- a failed job does not block sending the same file again
reset role;
update public.ocr_jobs set status = 'failed' where id = current_setting('test.job')::uuid;
call tests.login('owner@up.test');
select lives_ok(format($$ select public.create_ocr_job(%L, %L, 'b.jpg', 'image/jpeg', 1, 'abcdef', 'web') $$,
  current_setting('test.co'), current_setting('test.co') || '/y.jpg'), 'failed file can be sent again');

call tests.login('other@up.test');
select throws_ok(format($$ select public.find_ocr_duplicate(%L, 'abcdef') $$, current_setting('test.co')),
  '42501', null, 'outsiders cannot probe files');
select throws_ok(format($$ select public.create_ocr_job(%L, %L, 'c.pdf', 'application/pdf', 1) $$,
  current_setting('test.co'), current_setting('test.co') || '/c.pdf'), '42501', null, 'outsiders cannot queue files');

select * from finish();
rollback;
