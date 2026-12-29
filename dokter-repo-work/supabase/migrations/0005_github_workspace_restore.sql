-- Store the verified numeric GitHub account ID so a new guest session can
-- recover the previous workspace by reconnecting the same GitHub account.
alter table public.github_connections
  add column if not exists github_user_id bigint;

create unique index if not exists github_connections_github_user_id_uidx
  on public.github_connections (github_user_id)
  where github_user_id is not null;

-- This function is called only by the server using the service-role client,
-- after GitHub OAuth has verified the same numeric GitHub account ID.
create or replace function public.restore_github_workspace(
  p_previous_user_id uuid,
  p_current_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_previous_user_id = p_current_user_id then
    return;
  end if;

  if exists (
    select 1 from public.github_connections
    where user_id = p_current_user_id
  ) then
    raise exception 'Current workspace already has a GitHub connection';
  end if;

  -- Keep credentials already created in the current guest session if the
  -- same provider exists there; otherwise move the old encrypted credential.
  insert into public.provider_credentials (
    user_id, provider, ciphertext, iv, auth_tag, key_version,
    created_at, updated_at, key_hint, validated_at
  )
  select
    p_current_user_id, provider, ciphertext, iv, auth_tag, key_version,
    created_at, updated_at, key_hint, validated_at
  from public.provider_credentials
  where user_id = p_previous_user_id
  on conflict (user_id, provider) do nothing;

  delete from public.provider_credentials
  where user_id = p_previous_user_id;

  -- Old rate-limit windows should not follow a new session.
  delete from public.rate_limits
  where user_id = p_previous_user_id;

  -- Approval receipts are bound to the previous Supabase user ID. Pending
  -- approvals are therefore invalidated; completed records can move as history.
  update public.change_proposals
  set user_id = p_current_user_id,
      status = case when status in ('pending', 'approved') then 'stale' else status end,
      approval_token_hash = null,
      approval_expires_at = null
  where user_id = p_previous_user_id;

  update public.github_connections
  set user_id = p_current_user_id
  where user_id = p_previous_user_id;
end;
$function$;

revoke all on function public.restore_github_workspace(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restore_github_workspace(uuid, uuid) to service_role;
