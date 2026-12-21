begin;

create function private.cerrar_fechas_vencidas(
  p_ahora timestamptz, p_competencia_id uuid, p_solo_asignadas boolean
) returns integer
language plpgsql set search_path = '' as $$
declare cantidad integer;
begin
  with vencidas as (
    select f.id from public.fechas f
    where f.fecha_evento <= private.dia_limite_finalizacion(p_ahora)
      and f.estado in ('borrador', 'inscripciones', 'en_curso') and f.eliminado_en is null
      and (p_competencia_id is null or f.competencia_id = p_competencia_id)
      and (not p_solo_asignadas or private.jurado_fecha(f.id))
    order by f.id for update
  )
  update public.fechas f set estado = 'finalizada'
  from vencidas v where f.id = v.id;
  get diagnostics cantidad = row_count;
  return cantidad;
end;
$$;

-- Conservar la función que ya ejecuta Supabase Cron.
create or replace function private.finalizar_fechas_vencidas(p_ahora timestamptz default now()) returns integer
language sql security definer set search_path = '' as $$
  select private.cerrar_fechas_vencidas(p_ahora, null, false);
$$;

create function public.sincronizar_fechas_vencidas(p_competencia_id uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare organiza boolean := private.organiza_competencia(p_competencia_id);
begin
  if not organiza and not private.tiene_vinculo(p_competencia_id, 'jurado') then
    raise exception 'No tenés acceso a las fechas de esta competencia.';
  end if;
  return private.cerrar_fechas_vencidas(now(), p_competencia_id, not organiza);
end;
$$;

revoke all on function private.cerrar_fechas_vencidas(timestamptz,uuid,boolean),
  private.finalizar_fechas_vencidas(timestamptz) from public, anon, authenticated;
revoke all on function public.sincronizar_fechas_vencidas(uuid) from public, anon;
grant execute on function public.sincronizar_fechas_vencidas(uuid) to authenticated;

select private.finalizar_fechas_vencidas();
notify pgrst, 'reload schema';
commit;
