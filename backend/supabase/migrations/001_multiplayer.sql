create extension if not exists postgis;

create table if not exists public.birdgo_profiles (
  player_id text primary key,
  display_name text not null default 'Birder',
  avatar_color text not null default '#2f8ee8',
  accent_color text not null default '#ffffff',
  accessory text not null default 'cap',
  avatar_image text,
  bio text,
  share_presence boolean not null default true,
  share_activity boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.birdgo_presence (
  player_id text primary key references public.birdgo_profiles(player_id) on delete cascade,
  latitude double precision not null,
  longitude double precision not null,
  precision_meters integer not null default 250,
  last_seen_at timestamptz not null default now(),
  geog geography(Point, 4326)
);

create table if not exists public.birdgo_activity (
  id uuid primary key default gen_random_uuid(),
  player_id text not null references public.birdgo_profiles(player_id) on delete cascade,
  species_code text not null,
  com_name text not null,
  sci_name text,
  captured_at timestamptz not null,
  latitude double precision not null,
  longitude double precision not null,
  precision_meters integer not null default 1000,
  geog geography(Point, 4326),
  created_at timestamptz not null default now()
);

create table if not exists public.birdgo_blocks (
  blocker_id text not null references public.birdgo_profiles(player_id) on delete cascade,
  blocked_id text not null references public.birdgo_profiles(player_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create or replace function public.birdgo_set_geog()
returns trigger
language plpgsql
as $$
begin
  new.geog := ST_SetSRID(ST_MakePoint(new.longitude, new.latitude), 4326)::geography;
  return new;
end;
$$;

drop trigger if exists birdgo_presence_set_geog on public.birdgo_presence;
create trigger birdgo_presence_set_geog
before insert or update of latitude, longitude on public.birdgo_presence
for each row execute function public.birdgo_set_geog();

drop trigger if exists birdgo_activity_set_geog on public.birdgo_activity;
create trigger birdgo_activity_set_geog
before insert or update of latitude, longitude on public.birdgo_activity
for each row execute function public.birdgo_set_geog();

create index if not exists birdgo_presence_geog_idx on public.birdgo_presence using gist (geog);
create index if not exists birdgo_presence_last_seen_idx on public.birdgo_presence (last_seen_at desc);
create index if not exists birdgo_activity_player_recent_idx on public.birdgo_activity (player_id, captured_at desc);
create index if not exists birdgo_activity_geog_idx on public.birdgo_activity using gist (geog);

create or replace function public.birdgo_nearby_presence(
  in_lat double precision,
  in_lng double precision,
  in_radius_km double precision,
  in_limit integer
)
returns table (
  player_id text,
  latitude double precision,
  longitude double precision,
  precision_meters integer,
  last_seen_at timestamptz,
  distance_m double precision
)
language sql
stable
as $$
  select
    p.player_id,
    p.latitude,
    p.longitude,
    p.precision_meters,
    p.last_seen_at,
    ST_Distance(p.geog, ST_SetSRID(ST_MakePoint(in_lng, in_lat), 4326)::geography) as distance_m
  from public.birdgo_presence p
  where p.last_seen_at >= now() - interval '3 minutes'
    and ST_DWithin(
      p.geog,
      ST_SetSRID(ST_MakePoint(in_lng, in_lat), 4326)::geography,
      greatest(250, least(5000, in_radius_km * 1000))
    )
  order by distance_m asc
  limit greatest(1, least(50, in_limit));
$$;

alter table public.birdgo_profiles enable row level security;
alter table public.birdgo_presence enable row level security;
alter table public.birdgo_activity enable row level security;
alter table public.birdgo_blocks enable row level security;
