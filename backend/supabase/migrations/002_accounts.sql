create table if not exists public.birdgo_accounts (
  auth_user_id uuid primary key,
  player_id text not null unique,
  email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.birdgo_accounts enable row level security;
