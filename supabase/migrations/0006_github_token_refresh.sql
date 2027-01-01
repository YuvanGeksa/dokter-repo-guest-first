-- Persist encrypted refresh-token material for expiring GitHub App user tokens.
-- Existing non-expiring tokens remain valid with NULL expiry/refresh columns.
alter table public.github_connections
  add column if not exists access_token_expires_at timestamptz,
  add column if not exists refresh_token_ciphertext text,
  add column if not exists refresh_token_iv text,
  add column if not exists refresh_token_auth_tag text,
  add column if not exists refresh_token_expires_at timestamptz,
  add column if not exists refresh_lock_until timestamptz;

-- A single-use refresh token must not be exchanged concurrently by separate
-- serverless instances. This short lease is claimed atomically in Postgres.
create or replace function public.claim_github_token_refresh(
  p_user_id uuid,
  p_now timestamptz,
  p_lock_until timestamptz
)
returns boolean
language sql
security definer
set search_path = ''
as $function$
  with claimed as (
    update public.github_connections
    set refresh_lock_until = p_lock_until
    where user_id = p_user_id
      and (refresh_lock_until is null or refresh_lock_until <= p_now)
    returning 1
  )
  select exists(select 1 from claimed);
$function$;

revoke all on function public.claim_github_token_refresh(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_github_token_refresh(uuid, timestamptz, timestamptz) to service_role;
