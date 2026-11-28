revoke all on function public.birdgo_nearby_presence(double precision, double precision, double precision, integer) from public;
revoke all on function public.birdgo_migrate_guest(text, uuid, text, text) from public;
revoke all on function public.birdgo_redeem_invite(text, text) from public;
revoke all on function public.birdgo_activate_invite(text) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.birdgo_nearby_presence(double precision, double precision, double precision, integer) from anon';
    execute 'revoke all on function public.birdgo_migrate_guest(text, uuid, text, text) from anon';
    execute 'revoke all on function public.birdgo_redeem_invite(text, text) from anon';
    execute 'revoke all on function public.birdgo_activate_invite(text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.birdgo_nearby_presence(double precision, double precision, double precision, integer) from authenticated';
    execute 'revoke all on function public.birdgo_migrate_guest(text, uuid, text, text) from authenticated';
    execute 'revoke all on function public.birdgo_redeem_invite(text, text) from authenticated';
    execute 'revoke all on function public.birdgo_activate_invite(text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.birdgo_nearby_presence(double precision, double precision, double precision, integer) to service_role';
    execute 'grant execute on function public.birdgo_migrate_guest(text, uuid, text, text) to service_role';
    execute 'grant execute on function public.birdgo_redeem_invite(text, text) to service_role';
    execute 'grant execute on function public.birdgo_activate_invite(text) to service_role';
  end if;
end $$;
