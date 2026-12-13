-- Mantém o helper disponível para políticas RLS de usuários autenticados,
-- mas remove a execução desnecessária por visitantes anônimos.
begin;
revoke all on function private.is_workspace_member(uuid) from public, anon;
grant execute on function private.is_workspace_member(uuid) to authenticated, service_role;
commit;
