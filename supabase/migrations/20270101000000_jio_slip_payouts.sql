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
grant all on public.jio_slip_payouts to service_role;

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


-- Serialize the paid transition against slip edits and concurrent payout attempts.
create or replace function public.jio_record_slip_payout(
  p_cloud_key text,
  p_store_id uuid,
  p_paid_amount numeric,
  p_paid_by uuid,
  p_paid_by_username text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_slip public.jio_play_slips%rowtype;
  v_actual_store uuid;
  v_paid public.jio_slip_payouts%rowtype;
begin
  select * into v_slip
  from public.jio_play_slips
  where cloud_key = p_cloud_key
  for update;

  if not found then
    raise exception 'Original slip was not found.';
  end if;

  v_actual_store := v_slip.store_id;
  if v_actual_store is null and v_slip.created_by is not null then
    select store_id into v_actual_store
    from public.jio_store_members
    where user_id = v_slip.created_by;
  end if;
  if v_actual_store is distinct from p_store_id then
    raise exception 'Original slip does not belong to this store.';
  end if;

  insert into public.jio_slip_payouts (
    cloud_key, store_id, slip_owner, market, paid_amount, paid_by, paid_by_username
  ) values (
    p_cloud_key, p_store_id, coalesce(v_slip.data->>'user', 'Unknown'),
    coalesce(v_slip.data->>'head', 'Unknown'), p_paid_amount, p_paid_by, p_paid_by_username
  )
  on conflict (cloud_key) do nothing
  returning * into v_paid;

  if found then
    return jsonb_build_object(
      'status', 'paid',
      'payout', jsonb_build_object(
        'cloud_key', v_paid.cloud_key, 'paid_amount', v_paid.paid_amount,
        'paid_by_username', v_paid.paid_by_username, 'paid_at', v_paid.paid_at
      )
    );
  end if;

  select * into v_paid from public.jio_slip_payouts where cloud_key = p_cloud_key;
  return jsonb_build_object(
    'status', 'already_paid',
    'payout', jsonb_build_object(
      'cloud_key', v_paid.cloud_key, 'paid_amount', v_paid.paid_amount,
      'paid_by_username', v_paid.paid_by_username, 'paid_at', v_paid.paid_at
    )
  );
end;
$$;

revoke all on function public.jio_record_slip_payout(text, uuid, numeric, uuid, text) from public, anon, authenticated;
grant execute on function public.jio_record_slip_payout(text, uuid, numeric, uuid, text) to service_role;
