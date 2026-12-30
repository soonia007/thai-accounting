-- M18+: bills are read inside the app (TypeScript port of pdfstruct: pdf.js + Tesseract on the device),
-- so no connector is needed. The desktop connector (M17) stays as an option for watched folders.
-- D23 (owner 2026-12-30).
--
-- The app marks the job as being read in the app (processing), reads the file, then sends the
-- result with submit_ocr_result — the same checks and draft as the connector's (M19). If the app is
-- closed half-way, the job is picked up again after 15 minutes (by the app or by a connector).

drop function public.create_ocr_job(uuid, text, text, text, bigint, text, public.ocr_job_source);

create function public.create_ocr_job(
  p_company_id uuid, p_storage_path text, p_file_name text, p_mime text, p_size bigint,
  p_sha256 text default null, p_source public.ocr_job_source default 'web', p_read_in_app boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare v_id uuid;
begin
  if not private.has_role(p_company_id, '{owner,admin,accountant,staff}') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_source not in ('web', 'mobile') then
    raise exception 'OCR_SOURCE_INVALID' using errcode = 'P0001';
  end if;
  if split_part(coalesce(p_storage_path, ''), '/', 1) <> p_company_id::text then
    raise exception 'OCR_PATH_INVALID' using errcode = 'P0001';
  end if;
  if p_sha256 is not null and exists (
       select 1 from public.ocr_jobs
       where company_id = p_company_id and file_sha256 = lower(p_sha256) and status <> 'failed') then
    raise exception 'OCR_DUPLICATE' using errcode = 'P0001';
  end if;
  insert into public.ocr_jobs (company_id, source, storage_path, file_name, mime_type, size_bytes, file_sha256,
    status, started_at, attempts)
  values (p_company_id, p_source, p_storage_path, left(p_file_name, 255), p_mime, p_size, lower(p_sha256),
    case when p_read_in_app then 'processing' else 'queued' end::public.ocr_job_status,
    case when p_read_in_app then now() end, case when p_read_in_app then 1 else 0 end)
  returning id into v_id;
  return v_id;
end;
$$;

-- Read (again) in the app: a job waiting in the queue, one that failed, or one left half-read.
create or replace function public.start_ocr_in_app(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare j public.ocr_jobs;
begin
  select * into j from public.ocr_jobs where id = p_job_id for update;
  if j.id is null or not private.has_role(j.company_id, '{owner,admin,accountant,staff}') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if not (j.status in ('queued', 'failed')
          or (j.status = 'processing' and j.started_at < now() - interval '15 minutes')) then
    raise exception 'OCR_JOB_BUSY' using errcode = 'P0001';
  end if;
  update public.ocr_jobs set status = 'processing', started_at = now(), attempts = attempts + 1,
    error = null, finished_at = null, agent_key_id = null
  where id = p_job_id;
end;
$$;

-- The app's reading result (contract v1) or its error → same as a connector's result.
create or replace function public.submit_ocr_result(p_job_id uuid, p_raw jsonb, p_result jsonb, p_error text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare j public.ocr_jobs;
begin
  select * into j from public.ocr_jobs where id = p_job_id for update;
  if j.id is null or not private.has_role(j.company_id, '{owner,admin,accountant,staff}') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if j.status <> 'processing' or j.agent_key_id is not null then
    raise exception 'OCR_JOB_DONE' using errcode = 'P0001';
  end if;
  if p_error is null and (p_result is null or p_result ->> 'schema_version' is distinct from '1') then
    raise exception 'OCR_RESULT_INVALID' using errcode = 'P0001';
  end if;
  if octet_length(coalesce(p_raw::text, '')) > 2000000 then
    p_raw := jsonb_build_object('truncated', true);
  end if;
  update public.ocr_jobs set
    status = case when p_error is null then 'needs_review' else 'failed' end::public.ocr_job_status,
    raw_json = p_raw, result = p_result, error = left(p_error, 2000), finished_at = now()
  where id = p_job_id;
  if p_error is null then
    perform private.ocr_process(p_job_id);
  end if;
  select * into j from public.ocr_jobs where id = p_job_id;
  return jsonb_build_object('id', j.id, 'status', j.status, 'document_id', j.document_id,
    'issues', jsonb_array_length(j.validation));
end;
$$;

revoke execute on function public.create_ocr_job, public.start_ocr_in_app, public.submit_ocr_result from public, anon;
grant execute on function public.create_ocr_job, public.start_ocr_in_app, public.submit_ocr_result to authenticated;
