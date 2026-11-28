create table if not exists public.birdgo_account_links (
  legacy_player_id text primary key,
  auth_user_id uuid not null,
  player_id text not null,
  created_at timestamptz not null default now()
);

create index if not exists birdgo_account_links_auth_user_idx on public.birdgo_account_links (auth_user_id);

alter table public.birdgo_account_links enable row level security;
