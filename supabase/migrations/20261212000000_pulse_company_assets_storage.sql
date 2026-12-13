-- Vortan Pulse — Storage para logotipos/imagens de perfil das empresas.
-- Bucket PRIVADO; cada empresa só lê/grava dentro da pasta "<workspace_id>/".
-- Pré-requisito: public.workspace_members(workspace_id, user_id) já existe (migrações anteriores do Pulse).
-- Aplicar pelo SQL Editor do Supabase ou `supabase db push`. Não contém nenhuma chave.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('company-assets', 'company-assets', false, 2097152, array['image/png', 'image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "company_assets_select" on storage.objects;
drop policy if exists "company_assets_insert" on storage.objects;
drop policy if exists "company_assets_update" on storage.objects;
drop policy if exists "company_assets_delete" on storage.objects;

create policy "company_assets_select" on storage.objects for select to authenticated
using (
  bucket_id = 'company-assets'
  and exists (select 1 from public.workspace_members m
              where m.user_id = auth.uid() and m.workspace_id::text = (storage.foldername(name))[1])
);

create policy "company_assets_insert" on storage.objects for insert to authenticated
with check (
  bucket_id = 'company-assets'
  and exists (select 1 from public.workspace_members m
              where m.user_id = auth.uid() and m.workspace_id::text = (storage.foldername(name))[1])
);

create policy "company_assets_update" on storage.objects for update to authenticated
using (
  bucket_id = 'company-assets'
  and exists (select 1 from public.workspace_members m
              where m.user_id = auth.uid() and m.workspace_id::text = (storage.foldername(name))[1])
)
with check (
  bucket_id = 'company-assets'
  and exists (select 1 from public.workspace_members m
              where m.user_id = auth.uid() and m.workspace_id::text = (storage.foldername(name))[1])
);

create policy "company_assets_delete" on storage.objects for delete to authenticated
using (
  bucket_id = 'company-assets'
  and exists (select 1 from public.workspace_members m
              where m.user_id = auth.uid() and m.workspace_id::text = (storage.foldername(name))[1])
);
