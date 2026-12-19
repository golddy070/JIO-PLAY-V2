-- JIO-PLAY-V2 Supabase schema. Run once in Supabase SQL Editor.
-- RLS restricts cloud records to the configured Admin email.
create table if not exists public.jio_play_state (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.jio_play_slips (
  cloud_key text primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.jio_play_state enable row level security;
alter table public.jio_play_slips enable row level security;
drop policy if exists "JIO PLAY admin can read state" on public.jio_play_state;
drop policy if exists "JIO PLAY admin can insert state" on public.jio_play_state;
drop policy if exists "JIO PLAY admin can update state" on public.jio_play_state;
drop policy if exists "JIO PLAY admin can read slips" on public.jio_play_slips;
drop policy if exists "JIO PLAY admin can insert slips" on public.jio_play_slips;
drop policy if exists "JIO PLAY admin can update slips" on public.jio_play_slips;
drop policy if exists "JIO PLAY admin can delete slips" on public.jio_play_slips;
create policy "JIO PLAY admin can read state" on public.jio_play_state for select to authenticated using ((auth.jwt() ->> 'email') = 'golddy070@gmail.com');
create policy "JIO PLAY admin can insert state" on public.jio_play_state for insert to authenticated with check ((auth.jwt() ->> 'email') = 'golddy070@gmail.com');
create policy "JIO PLAY admin can update state" on public.jio_play_state for update to authenticated using ((auth.jwt() ->> 'email') = 'golddy070@gmail.com') with check ((auth.jwt() ->> 'email') = 'golddy070@gmail.com');
create policy "JIO PLAY admin can read slips" on public.jio_play_slips for select to authenticated using ((auth.jwt() ->> 'email') = 'golddy070@gmail.com');
create policy "JIO PLAY admin can insert slips" on public.jio_play_slips for insert to authenticated with check ((auth.jwt() ->> 'email') = 'golddy070@gmail.com');
create policy "JIO PLAY admin can update slips" on public.jio_play_slips for update to authenticated using ((auth.jwt() ->> 'email') = 'golddy070@gmail.com') with check ((auth.jwt() ->> 'email') = 'golddy070@gmail.com');
create policy "JIO PLAY admin can delete slips" on public.jio_play_slips for delete to authenticated using ((auth.jwt() ->> 'email') = 'golddy070@gmail.com');
grant select, insert, update on public.jio_play_state to authenticated;
grant select, insert, update, delete on public.jio_play_slips to authenticated;


-- Per-account slip logos. Each authenticated account can manage only its own folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('jio-play-logos', 'jio-play-logos', true, 1048576, array['image/png','image/jpeg','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 1048576,
  allowed_mime_types = array['image/png','image/jpeg','image/webp'];

drop policy if exists "JIO PLAY logos are publicly readable" on storage.objects;
create policy "JIO PLAY logos are publicly readable" on storage.objects for select to public
using (bucket_id = 'jio-play-logos');

drop policy if exists "JIO PLAY users upload own logo" on storage.objects;
create policy "JIO PLAY users upload own logo" on storage.objects for insert to authenticated
with check (bucket_id = 'jio-play-logos' and (storage.foldername(name))[1] =
  case when lower(coalesce(auth.jwt() ->> 'email', '')) = 'golddy070@gmail.com' then 'admin'
  else lower(split_part(coalesce(auth.jwt() ->> 'email', ''), '@', 1)) end);

drop policy if exists "JIO PLAY users update own logo" on storage.objects;
create policy "JIO PLAY users update own logo" on storage.objects for update to authenticated
using (bucket_id = 'jio-play-logos' and (storage.foldername(name))[1] =
  case when lower(coalesce(auth.jwt() ->> 'email', '')) = 'golddy070@gmail.com' then 'admin'
  else lower(split_part(coalesce(auth.jwt() ->> 'email', ''), '@', 1)) end)
with check (bucket_id = 'jio-play-logos' and (storage.foldername(name))[1] =
  case when lower(coalesce(auth.jwt() ->> 'email', '')) = 'golddy070@gmail.com' then 'admin'
  else lower(split_part(coalesce(auth.jwt() ->> 'email', ''), '@', 1)) end);

drop policy if exists "JIO PLAY users delete own logo" on storage.objects;
create policy "JIO PLAY users delete own logo" on storage.objects for delete to authenticated
using (bucket_id = 'jio-play-logos' and (storage.foldername(name))[1] =
  case when lower(coalesce(auth.jwt() ->> 'email', '')) = 'golddy070@gmail.com' then 'admin'
  else lower(split_part(coalesce(auth.jwt() ->> 'email', ''), '@', 1)) end);
