-- JIO PLAY store-shared slip payout register.
-- A unique cloud_key makes the paid transition idempotent under concurrent requests.
create table if not exists public.jio_slip_payouts (
  id bigint generated always as identity primary key,
  cloud_key text not null unique,
  store_id uuid not null,
  slip_owner text not null,
  market text not null,
  paid_amount numeric(12,2) not null check (paid_amount >= 0),
  paid_by uuid not null,
  paid_by_username text not null,
  paid_at timestamptz not null default now()
);

create index if not exists jio_slip_payouts_store_paid_at_idx
  on public.jio_slip_payouts (store_id, paid_at desc);

alter table public.jio_slip_payouts enable row level security;
revoke all on public.jio_slip_payouts from anon, authenticated;

-- Once paid, the original slip is immutable so its identity/data cannot be swapped.
create or replace function public.jio_prevent_paid_slip_mutation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_key text;
begin
  target_key := case when TG_OP = 'DELETE' then OLD.cloud_key else OLD.cloud_key end;
  if exists (select 1 from public.jio_slip_payouts p where p.cloud_key = target_key) then
    raise exception 'Paid slips cannot be changed or deleted.';
  end if;
  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end;
$$;

drop trigger if exists jio_prevent_paid_slip_mutation on public.jio_play_slips;
create trigger jio_prevent_paid_slip_mutation
before update or delete on public.jio_play_slips
for each row execute function public.jio_prevent_paid_slip_mutation();
