create table if not exists public.birdgo_invites (
  code text primary key,
  inviter_player_id text not null references public.birdgo_profiles(player_id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'redeemed', 'rewarded', 'expired')),
  redeemed_by_player_id text references public.birdgo_profiles(player_id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  redeemed_at timestamptz,
  rewarded_at timestamptz
);
create index if not exists birdgo_invites_inviter_idx on public.birdgo_invites (inviter_player_id, created_at desc);
create unique index if not exists birdgo_invites_one_redemption_per_invitee on public.birdgo_invites (redeemed_by_player_id) where redeemed_by_player_id is not null;

create table if not exists public.birdgo_friendships (
  player_id text not null references public.birdgo_profiles(player_id) on delete cascade,
  friend_player_id text not null references public.birdgo_profiles(player_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (player_id, friend_player_id),
  check (player_id <> friend_player_id)
);

create table if not exists public.birdgo_rewards (
  player_id text not null references public.birdgo_profiles(player_id) on delete cascade,
  reward_key text not null,
  created_at timestamptz not null default now(),
  primary key (player_id, reward_key)
);

alter table public.birdgo_invites enable row level security;
alter table public.birdgo_friendships enable row level security;
alter table public.birdgo_rewards enable row level security;
