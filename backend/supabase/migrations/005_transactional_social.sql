create or replace function public.birdgo_migrate_guest(
  in_legacy_player_id text,
  in_auth_user_id uuid,
  in_email text,
  in_player_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  existing_auth uuid;
  target_exists boolean;
  legacy_exists boolean;
begin
  insert into public.birdgo_accounts (auth_user_id, player_id, email, updated_at)
  values (in_auth_user_id, in_player_id, in_email, now())
  on conflict (auth_user_id) do update set email = excluded.email, updated_at = now();

  select auth_user_id into existing_auth
  from public.birdgo_account_links
  where legacy_player_id = in_legacy_player_id;

  if existing_auth is not null and existing_auth <> in_auth_user_id then
    raise exception 'This guest profile is already linked to a different account.';
  end if;

  select exists(select 1 from public.birdgo_profiles where player_id = in_player_id) into target_exists;
  select exists(select 1 from public.birdgo_profiles where player_id = in_legacy_player_id) into legacy_exists;

  if not target_exists then
    if legacy_exists and in_legacy_player_id <> in_player_id then
      insert into public.birdgo_profiles (
        player_id, display_name, avatar_color, accent_color, accessory, avatar_image, bio, share_presence, share_activity, updated_at
      )
      select in_player_id, display_name, avatar_color, accent_color, accessory, avatar_image, bio, share_presence, share_activity, now()
      from public.birdgo_profiles
      where player_id = in_legacy_player_id;
    else
      insert into public.birdgo_profiles (player_id) values (in_player_id);
    end if;
  end if;

  if legacy_exists and in_legacy_player_id <> in_player_id then
    if not exists(select 1 from public.birdgo_activity where player_id = in_player_id) then
      insert into public.birdgo_activity (
        player_id, species_code, com_name, sci_name, captured_at, latitude, longitude, precision_meters, created_at
      )
      select in_player_id, species_code, com_name, sci_name, captured_at, latitude, longitude, precision_meters, created_at
      from public.birdgo_activity
      where player_id = in_legacy_player_id
      order by captured_at desc
      limit 5;
    end if;

    insert into public.birdgo_blocks (blocker_id, blocked_id)
    select in_player_id, blocked_id
    from public.birdgo_blocks
    where blocker_id = in_legacy_player_id and blocked_id <> in_player_id
    on conflict do nothing;

    insert into public.birdgo_blocks (blocker_id, blocked_id)
    select blocker_id, in_player_id
    from public.birdgo_blocks
    where blocked_id = in_legacy_player_id and blocker_id <> in_player_id
    on conflict do nothing;

    update public.birdgo_profiles
    set share_presence = false, share_activity = false, updated_at = now()
    where player_id = in_legacy_player_id;
  end if;

  insert into public.birdgo_account_links (legacy_player_id, auth_user_id, player_id)
  values (in_legacy_player_id, in_auth_user_id, in_player_id)
  on conflict (legacy_player_id) do nothing;
end;
$$;

create or replace function public.birdgo_redeem_invite(
  in_code text,
  in_invitee_player_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  invite_row public.birdgo_invites%rowtype;
begin
  if exists(select 1 from public.birdgo_invites where redeemed_by_player_id = in_invitee_player_id) then
    raise exception 'This account has already redeemed an invite.';
  end if;

  update public.birdgo_invites
  set status = 'redeemed', redeemed_by_player_id = in_invitee_player_id, redeemed_at = now()
  where code = in_code
    and status = 'pending'
    and expires_at > now()
    and inviter_player_id <> in_invitee_player_id
  returning * into invite_row;

  if invite_row.code is null then
    raise exception 'Invalid or unavailable invite.';
  end if;

  if exists(
    select 1 from public.birdgo_blocks
    where (blocker_id = in_invitee_player_id and blocked_id = invite_row.inviter_player_id)
       or (blocker_id = invite_row.inviter_player_id and blocked_id = in_invitee_player_id)
  ) then
    raise exception 'Invalid or unavailable invite.';
  end if;

  insert into public.birdgo_friendships (player_id, friend_player_id)
  values
    (invite_row.inviter_player_id, in_invitee_player_id),
    (in_invitee_player_id, invite_row.inviter_player_id)
  on conflict do nothing;

  return jsonb_build_object(
    'code', invite_row.code,
    'inviter_player_id', invite_row.inviter_player_id,
    'status', invite_row.status,
    'redeemed_by_player_id', invite_row.redeemed_by_player_id,
    'created_at', invite_row.created_at,
    'expires_at', invite_row.expires_at,
    'redeemed_at', invite_row.redeemed_at
  );
end;
$$;

create or replace function public.birdgo_activate_invite(
  in_invitee_player_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  inviter text;
begin
  update public.birdgo_invites
  set status = 'rewarded', rewarded_at = now()
  where redeemed_by_player_id = in_invitee_player_id
    and status = 'redeemed'
  returning inviter_player_id into inviter;

  if inviter is not null then
    insert into public.birdgo_rewards (player_id, reward_key)
    values
      (in_invitee_player_id, 'flocking-together'),
      (inviter, 'flocking-together')
    on conflict do nothing;
  end if;
end;
$$;
