create or replace function public.birdgo_delete_account_data(
  in_auth_user_id uuid,
  in_player_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  legacy_ids text[];
  ids text[];
begin
  select coalesce(array_agg(legacy_player_id), '{}')
  into legacy_ids
  from public.birdgo_account_links
  where auth_user_id = in_auth_user_id;

  select array_agg(distinct player_id)
  into ids
  from (
    select in_player_id as player_id
    union all
    select unnest(legacy_ids)
  ) all_ids;

  delete from public.birdgo_invites
  where inviter_player_id = any(ids) or redeemed_by_player_id = any(ids);

  delete from public.birdgo_friendships
  where player_id = any(ids) or friend_player_id = any(ids);

  delete from public.birdgo_rewards where player_id = any(ids);

  delete from public.birdgo_blocks
  where blocker_id = any(ids) or blocked_id = any(ids);

  delete from public.birdgo_activity where player_id = any(ids);
  delete from public.birdgo_presence where player_id = any(ids);
  delete from public.birdgo_account_links where auth_user_id = in_auth_user_id;
  delete from public.birdgo_accounts where auth_user_id = in_auth_user_id;
  delete from public.birdgo_profiles where player_id = any(ids);
end;
$$;

revoke all on function public.birdgo_delete_account_data(uuid, text) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.birdgo_delete_account_data(uuid, text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.birdgo_delete_account_data(uuid, text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.birdgo_delete_account_data(uuid, text) to service_role';
  end if;
end $$;
