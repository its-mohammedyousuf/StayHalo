create or replace function public.apply_calendar_stay(
  p_property_id uuid,
  p_guest_name text,
  p_check_in date,
  p_check_out date,
  p_source text
)
returns void
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_updated integer;
begin
  if p_property_id is null
    or p_guest_name is null
    or char_length(p_guest_name) > 160
    or p_source is null
    or char_length(p_source) > 160
    or ((p_check_in is null) <> (p_check_out is null))
    or (p_check_in is not null and p_check_out <= p_check_in) then
    raise exception 'Invalid calendar stay details.' using errcode = '22023';
  end if;

  update public.properties
  set guest = guest || jsonb_build_object(
        'name', p_guest_name,
        'checkInDate', coalesce(p_check_in::text, ''),
        'checkOutDate', coalesce(p_check_out::text, '')
      ),
      settings = settings || jsonb_build_object('source', p_source)
  where id = p_property_id
    and owner_id = auth.uid();

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'Property not found.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.apply_calendar_stay(uuid, text, date, date, text)
  from public, anon;
grant execute on function public.apply_calendar_stay(uuid, text, date, date, text)
  to authenticated;
