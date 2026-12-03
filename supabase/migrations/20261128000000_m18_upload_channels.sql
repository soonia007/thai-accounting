-- M18: import channels (web drag & drop, phone camera/gallery, share sheet).
-- Every channel ends in the same ocr_jobs row; the desktop folder agent (M17) already does.
-- Here: one duplicate rule for all channels (same file content = same job, unless that job failed),
-- a pre-upload check so the app skips uploading a duplicate, and clean-up of a file whose job
-- was never created.

-- Same file already sent? Returns the existing job (a failed one does not count), or null.
create or replace function public.find_ocr_duplicate(p_company_id uuid, p_sha256 text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare v jsonb;
begin
  if not private.is_member(p_company_id) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  select jsonb_build_object('id', j.id, 'file_name', j.file_name, 'status', j.status,
                            'source', j.source, 'created_at', j.created_at)
    into v
  from public.ocr_jobs j
  where j.company_id = p_company_id and j.file_sha256 = lower(p_sha256) and j.status <> 'failed'
  order by j.created_at desc
  limit 1;
  return v;
end;
$$;

-- create_ocr_job: same signature as M17, now with the duplicate rule and a path check.
create or replace function public.create_ocr_job(
  p_company_id uuid, p_storage_path text, p_file_name text, p_mime text, p_size bigint,
  p_sha256 text default null, p_source public.ocr_job_source default 'web')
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
  insert into public.ocr_jobs (company_id, source, storage_path, file_name, mime_type, size_bytes, file_sha256)
  values (p_company_id, p_source, p_storage_path, left(p_file_name, 255), p_mime, p_size, lower(p_sha256))
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.find_ocr_duplicate from public, anon;
grant execute on function public.find_ocr_duplicate to authenticated;

-- The uploader may remove their own file while no job points at it (upload ok, job refused).
create policy ocr_files_delete_orphan on storage.objects for delete to authenticated
  using (bucket_id = 'ocr-files'
         and owner_id = (select auth.uid())::text
         and not exists (select 1 from public.ocr_jobs j where j.storage_path = storage.objects.name));
