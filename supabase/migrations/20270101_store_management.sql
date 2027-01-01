-- JIO PLAY Store Management foundation.
-- Safe, additive migration: preserves existing users, slips, printer settings and logos.
create table if not exists public.jio_stores (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 80),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.jio_store_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  store_id uuid not null references public.jio_stores(id) on delete cascade,
  store_role text not null check (store_role in ('owner','manager','employee')),
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now()
);
create index if not exists jio_store_members_store_idx on public.jio_store_members(store_id);

alter table public.jio_play_slips add column if not exists store_id uuid references public.jio_stores(id) on delete set null;
alter table public.jio_play_slips add column if not exists created_by uuid references auth.users(id) on delete set null;
create index if not exists jio_play_slips_store_created_idx on public.jio_play_slips(store_id, created_at desc);

-- Backfill existing slips only when the stored username maps exactly to a
-- JIO PLAY Auth account that already has a store membership.
update public.jio_play_slips as slips
set store_id = members.store_id,
    created_by = auth_user.id
from auth.users as auth_user
join public.jio_store_members as members on members.user_id = auth_user.id
where lower(auth_user.email) = lower(trim(slips.data->>'user')) || '@users.jio-play-v2.invalid'
  and slips.store_id is null;

alter table public.jio_stores enable row level security;
alter table public.jio_store_members enable row level security;
-- All store mutations and reads are performed by authenticated Edge Functions
-- using the service role after checking the caller's identity and store role.
revoke all on public.jio_stores from anon, authenticated;
revoke all on public.jio_store_members from anon, authenticated;
grant all on public.jio_stores to service_role;
grant all on public.jio_store_members to service_role;
grant select, insert, update on public.jio_play_slips to service_role;
