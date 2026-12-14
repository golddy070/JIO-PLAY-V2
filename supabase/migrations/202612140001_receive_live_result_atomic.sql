-- Atomically update only one market result inside JIO PLAY's existing savedResults JSON.
-- The function is callable only by the service_role used inside the receiving Edge Function.

create or replace function public.receive_live_result_atomic(
  p_result_date text,
  p_market_name text,
  p_result jsonb,
  p_updated_at_ms bigint
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  update public.jio_play_state
  set data = jsonb_set(
    data,
    '{meta}',
    coalesce(data->'meta', '{}'::jsonb) ||
    jsonb_build_object(
      'savedResults',
      coalesce(data #> '{meta,savedResults}', '{}'::jsonb) ||
      jsonb_build_object(
        p_result_date,
        coalesce(data #> array['meta', 'savedResults', p_result_date], '{}'::jsonb) ||
        jsonb_build_object(p_market_name, p_result)
      ),
      'updatedAt', p_updated_at_ms
    ),
    true
  ),
  updated_at = now()
  where id = 'main';

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.receive_live_result_atomic(text, text, jsonb, bigint) from public;
revoke all on function public.receive_live_result_atomic(text, text, jsonb, bigint) from anon;
revoke all on function public.receive_live_result_atomic(text, text, jsonb, bigint) from authenticated;
grant execute on function public.receive_live_result_atomic(text, text, jsonb, bigint) to service_role;
