begin;

-- El sorteo directo ya incluye el número y los integrantes de cada cruce.
create or replace function public.iniciar_eliminatorias(p_fecha_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.sorteos%rowtype; cruces jsonb;
begin
  perform private.exigir_organizacion_fecha(p_fecha_id);
  select * into s from public.sorteos where fecha_id = p_fecha_id and vigente;
  if not found then raise exception 'Generá el sorteo antes de comenzar.'; end if;
  if exists (select 1 from public.cruces_eliminatorias where sorteo_id = s.id) then return s.id; end if;
  if s.plan->>'tipo' = 'clasificatorias' then raise exception 'Completá y cerrá las clasis primero.'; end if;
  if (select estado from public.fechas where id = p_fecha_id) not in ('borrador', 'inscripciones') then
    raise exception 'La fecha ya comenzó.';
  end if;
  cruces := s.plan->'cruces';
  if jsonb_typeof(cruces) is distinct from 'array' then raise exception 'El sorteo guardado no tiene cruces válidos.'; end if;
  if jsonb_array_length(cruces) <> (case coalesce(s.plan->>'fase_inicial', s.plan->>'tipo') when 'dieciseisavos' then 16 else 8 end) then
    raise exception 'La cantidad de cruces guardados no coincide con la fase inicial.';
  end if;
  if (select sum(jsonb_array_length(c->'inscripciones')) from jsonb_array_elements(cruces) c) < 2 then
    raise exception 'Se necesitan al menos dos inscripciones para iniciar eliminatorias.';
  end if;
  perform private.crear_cuadro_con_cruces(s.id, cruces);
  update public.fechas set estado = 'en_curso' where id = p_fecha_id;
  return s.id;
end;
$$;

-- El cupo identifica una asignación por grupo y se conserva al reemplazarla.
-- Las planillas conservan siempre el jurado que las escribió.
alter table public.jurados_clasificatorias add column cupo_id uuid;
alter table public.votaciones_clasificatorias add column cupo_id uuid;
create unique index jurados_clasi_cupo on public.jurados_clasificatorias (grupo_id, (coalesce(cupo_id, jurado_id)));
create index votaciones_clasi_cupo on public.votaciones_clasificatorias (tanda_id, (coalesce(cupo_id, jurado_id)));
create unique index votaciones_clasi_cupo_finalizado on public.votaciones_clasificatorias (tanda_id, (coalesce(cupo_id, jurado_id)))
  where estado = 'finalizada';

create function private.asignar_cupo_planilla() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select j.cupo_id into new.cupo_id
  from public.tandas_clasificatorias t join public.jurados_clasificatorias j on j.grupo_id = t.grupo_id
  where t.id = new.tanda_id and j.jurado_id = new.jurado_id;
  return new;
end;
$$;
create trigger asignar_cupo_planilla before insert on public.votaciones_clasificatorias
  for each row execute function private.asignar_cupo_planilla();

create function private.cupo_pendiente_clasi(p_grupo uuid, p_cupo uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tandas_clasificatorias t
    where t.grupo_id = p_grupo and t.estado = 'en_curso'
      and not exists (
        select 1 from public.votaciones_clasificatorias v
        where v.tanda_id = t.id and v.estado = 'finalizada' and coalesce(v.cupo_id, v.jurado_id) = p_cupo
      )
  );
$$;

create function public.jurados_reemplazables_clasi(p_fecha_id uuid)
returns table (jurado_id uuid, apartado text)
language sql stable security definer set search_path = '' as $$
  select j.jurado_id, 'clasi_' || lower(g.nombre)
  from public.fechas f
  join public.clasificatorias c on c.fecha_id = f.id
  join public.grupos_clasificatorias g on g.clasificatoria_id = c.id
  join public.jurados_clasificatorias j on j.grupo_id = g.id
  where f.id = p_fecha_id and f.estado = 'en_curso' and c.estado = 'en_curso'
    and private.organiza_fecha(f.id)
    and not exists (
      select 1 from public.vinculos_competencia v
      where v.competencia_id = f.competencia_id and v.usuario_id = j.jurado_id and v.rol = 'jurado' and v.estado = 'activo'
    )
    and private.cupo_pendiente_clasi(g.id, coalesce(j.cupo_id, j.jurado_id));
$$;

create function public.reemplazar_jurado_clasi(p_fecha_id uuid, p_apartado text, p_jurado_id uuid, p_reemplazo_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_competencia uuid; v_grupo uuid; v_cupo uuid; v_nombre text;
begin
  perform private.exigir_organizacion_fecha(p_fecha_id);
  select f.competencia_id, g.id, coalesce(j.cupo_id, j.jurado_id)
    into v_competencia, v_grupo, v_cupo
  from public.fechas f
  join public.clasificatorias c on c.fecha_id = f.id
  join public.grupos_clasificatorias g on g.clasificatoria_id = c.id
  join public.jurados_clasificatorias j on j.grupo_id = g.id
  where f.id = p_fecha_id and f.estado = 'en_curso' and c.estado = 'en_curso'
    and p_apartado = 'clasi_' || lower(g.nombre) and j.jurado_id = p_jurado_id;
  if not found then raise exception 'La asignación cambió o las clasificatorias ya no están en curso.'; end if;
  if not exists (select 1 from public.jurados_reemplazables_clasi(p_fecha_id) j
    where j.jurado_id = p_jurado_id and j.apartado = p_apartado) then
    raise exception 'Solo se puede reemplazar a un jurado sin acceso que tenga planillas pendientes.';
  end if;
  select p.nombre into v_nombre from public.perfiles p join public.vinculos_competencia v on v.usuario_id = p.id
  where p.id = p_reemplazo_id and v.competencia_id = v_competencia and v.rol = 'jurado' and v.estado = 'activo';
  if not found then raise exception 'Elegí un jurado con vínculo activo en esta competencia.'; end if;
  if exists (select 1 from public.jurados_clasificatorias j
    where j.grupo_id = v_grupo and (j.jurado_id = p_reemplazo_id or coalesce(j.cupo_id, j.jurado_id) = p_reemplazo_id)
      and j.jurado_id <> p_jurado_id)
    or exists (
      select 1 from public.votaciones_clasificatorias v join public.tandas_clasificatorias t on t.id = v.tanda_id
      where t.grupo_id = v_grupo and v.jurado_id = p_reemplazo_id and coalesce(v.cupo_id, v.jurado_id) <> v_cupo
    ) then
    raise exception 'Ese jurado ya ocupa u ocupó otro cupo de este grupo.';
  end if;

  update public.jurados_clasificatorias set jurado_id = p_reemplazo_id, nombre = v_nombre, cupo_id = v_cupo
    where grupo_id = v_grupo and jurado_id = p_jurado_id;
  update public.jurados_fecha set jurado_id = p_reemplazo_id
    where fecha_id = p_fecha_id and apartado = p_apartado and jurado_id = p_jurado_id;
  insert into public.auditoria_accesos(competencia_id, actor_id, usuario_id, accion, detalle)
    values (v_competencia, auth.uid(), p_reemplazo_id, 'reemplazar_jurado_clasi',
      jsonb_build_object('fecha_id', p_fecha_id, 'grupo_id', v_grupo, 'jurado_anterior', p_jurado_id));
end;
$$;

-- Reutilizar validación, guardado e idempotencia de la planilla, sumando el
-- cierre por cupos para aquellas tandas con votos de un jurado anterior.
alter function public.guardar_votacion_clasificatoria(uuid,jsonb,integer,boolean) set schema private;
alter function private.guardar_votacion_clasificatoria(uuid,jsonb,integer,boolean) rename to guardar_votacion_clasi_validada;
revoke all on function private.guardar_votacion_clasi_validada(uuid,jsonb,integer,boolean) from public,anon,authenticated;

create function public.guardar_votacion_clasificatoria(p_tanda_id uuid, p_puntuaciones jsonb, p_version integer, p_finalizar boolean)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_grupo uuid; v_cupo uuid; v_version integer;
begin
  perform id from public.fechas where id = private.fecha_recurso('tanda', p_tanda_id) for update;
  select j.grupo_id, coalesce(j.cupo_id, j.jurado_id) into v_grupo, v_cupo
  from public.tandas_clasificatorias t join public.jurados_clasificatorias j on j.grupo_id = t.grupo_id
  where t.id = p_tanda_id and j.jurado_id = auth.uid() and private.jurado_grupo(j.grupo_id);
  if v_cupo is not null and exists (
    select 1 from public.votaciones_clasificatorias v
    where v.tanda_id = p_tanda_id and v.estado = 'finalizada' and v.jurado_id <> auth.uid()
      and coalesce(v.cupo_id, v.jurado_id) = v_cupo
  ) then
    raise exception 'Este cupo ya tiene una planilla finalizada para esta tanda.';
  end if;
  v_version := private.guardar_votacion_clasi_validada(p_tanda_id, p_puntuaciones, p_version, p_finalizar);
  if p_finalizar then
    update public.tandas_clasificatorias t set estado = 'finalizada', version = version + 1
    where t.id = p_tanda_id and t.estado = 'en_curso'
      and not exists (
        select 1 from public.jurados_clasificatorias j where j.grupo_id = v_grupo
          and not exists (
            select 1 from public.votaciones_clasificatorias v
            where v.tanda_id = t.id and v.estado = 'finalizada'
              and coalesce(v.cupo_id, v.jurado_id) = coalesce(j.cupo_id, j.jurado_id)
          )
      );
  end if;
  return v_version;
end;
$$;

create or replace function public.consultar_tandas_jurado(p_grupo_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_cupo uuid;
begin
  perform id from public.fechas where id = private.fecha_recurso('grupo', p_grupo_id) for update;
  if not private.jurado_grupo(p_grupo_id) then raise exception 'No tenés este grupo asignado o tu acceso fue revocado.'; end if;
  select coalesce(j.cupo_id, j.jurado_id) into v_cupo from public.jurados_clasificatorias j
    where j.grupo_id = p_grupo_id and j.jurado_id = auth.uid();
  return jsonb_build_object(
    'tandas', coalesce((
      select jsonb_agg(to_jsonb(t) || jsonb_build_object('planilla_cubierta', exists (
        select 1 from public.votaciones_clasificatorias v
        where v.tanda_id = t.id and v.estado = 'finalizada' and v.jurado_id <> auth.uid()
          and coalesce(v.cupo_id, v.jurado_id) = v_cupo
      )) order by t.numero)
      from public.tandas_clasificatorias t where t.grupo_id = p_grupo_id
    ), '[]'::jsonb),
    'votos', coalesce((
      select jsonb_agg(to_jsonb(v) order by t.numero)
      from public.votaciones_clasificatorias v join public.tandas_clasificatorias t on t.id = v.tanda_id
      where t.grupo_id = p_grupo_id and v.jurado_id = auth.uid()
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function private.datos_ranking_clasi(p_clasificatoria_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
with configuracion as (
  select c.*, f.estado as fecha_estado
  from public.clasificatorias c join public.fechas f on f.id = c.fecha_id
  where c.id = p_clasificatoria_id
), grupos as (
  select g.id, g.nombre, count(j.jurado_id)::integer as esperados
  from public.grupos_clasificatorias g
  left join public.jurados_clasificatorias j on j.grupo_id = g.id
  where g.clasificatoria_id = p_clasificatoria_id
  group by g.id, g.nombre
), entradas as (
  select t.id as tanda_id, t.numero, t.estado as tanda_estado,
    g.id as grupo_id, g.nombre as grupo, g.esperados,
    e.value as entrada, e.value ->> 'id' as inscripcion_id
  from grupos g join public.tandas_clasificatorias t on t.grupo_id = g.id
  cross join lateral jsonb_array_elements(t.entradas) e(value)
), detalle as (
  select e.*, coalesce(v.jurado_id, j.jurado_id) as jurado_id,
    case when v.jurado_id is distinct from j.jurado_id then coalesce(autor.nombre, j.nombre) else j.nombre end as jurado_nombre,
    v.estado as voto_estado,
    case when v.estado = 'finalizada' and notas.filas = 1
      and notas.valida then notas.total else null end as total_jurado
  from entradas e
  join public.jurados_clasificatorias j on j.grupo_id = e.grupo_id
  left join lateral (
    select voto.* from public.votaciones_clasificatorias voto
    where voto.tanda_id = e.tanda_id
      and coalesce(voto.cupo_id, voto.jurado_id) = coalesce(j.cupo_id, j.jurado_id)
      and (voto.estado = 'finalizada' or voto.jurado_id = j.jurado_id)
    order by (voto.estado = 'finalizada') desc
    limit 1
  ) v on true
  left join public.perfiles autor on autor.id = v.jurado_id
  cross join lateral (
    select count(*) as filas,
      bool_and(jsonb_array_length(case when jsonb_typeof(f.value -> 'casillas') = 'array'
        then f.value -> 'casillas' else '[]'::jsonb end) = cardinality(c.casillas)
        and coalesce(p.valida, false)) as valida,
      sum(p.total) as total
    from configuracion c
    cross join lateral jsonb_array_elements(coalesce(v.puntuaciones, '[]'::jsonb)) f(value)
    cross join lateral (
      select sum(case when jsonb_typeof(p.value) = 'number'
          then (p.value #>> '{}')::numeric else null end) as total,
        bool_and(case when jsonb_typeof(p.value) = 'number'
          then (p.value #>> '{}')::numeric between 0 and 4 else jsonb_typeof(p.value) = 'null' end) as valida
      from jsonb_array_elements(case when jsonb_typeof(f.value -> 'casillas') = 'array'
        then f.value -> 'casillas' else '[]'::jsonb end) p(value)
    ) p
    where f.value ->> 'inscripcion_id' = e.inscripcion_id
  ) notas
), puntuadas as (
  select e.*,
    coalesce(d.entregados, 0) as jurados_finalizados,
    (e.esperados > 0 and d.entregados = e.esperados) as completa,
    case when e.esperados > 0 and d.entregados = e.esperados
      then d.total else null end as puntos,
    coalesce(d.detalle_jurados, '[]'::jsonb) as detalle_jurados
  from entradas e
  left join lateral (
    select count(*) filter (where total_jurado is not null)::integer as finalizados,
      sum(total_jurado) as total,
      count(*) filter(where voto_estado='finalizada')::integer as entregados,
      jsonb_agg(jsonb_build_object('jurado_id', jurado_id,
        'nombre', jurado_nombre, 'estado', coalesce(voto_estado, 'sin_guardar'),
        'total', total_jurado) order by jurado_nombre, jurado_id) as detalle_jurados
    from detalle d where d.inscripcion_id = e.inscripcion_id and d.tanda_id = e.tanda_id
  ) d on true
), ordenadas as (
  select p.*, case when completa and puntos is not null then rank() over (
    order by completa desc, puntos desc nulls last)::integer else null end as puesto
  from puntuadas p
), resumen as (
  select count(*)::integer as total,
    count(distinct inscripcion_id)::integer as distintos,
    count(*) filter (where completa)::integer as completos
  from ordenadas
), disponibilidad as (
  select r.*, c.clasifican,
    ((select count(*) from grupos) between 1 and 3
      and (select min(esperados) > 0 and min(esperados) = max(esperados) from grupos)
      and r.total = r.distintos
      and r.total = r.completos and r.total > 0
      and not exists (select 1 from entradas where tanda_estado <> 'finalizada')) as lista
  from resumen r cross join configuracion c
), punto_corte as (
  select o.puntos from ordenadas o cross join disponibilidad d
  where d.lista and o.puntos is not null order by o.puntos desc, o.inscripcion_id
  offset (select greatest(least(c.clasifican,(select count(*) from ordenadas where puntos is not null)) - 1,0) from configuracion c) limit 1
), corte as (
  select (select puntos from punto_corte) as puntos,
    coalesce((select jsonb_agg(inscripcion_id order by inscripcion_id) from ordenadas
      where puntos > (select puntos from punto_corte)), '[]'::jsonb) as directos,
    coalesce((select jsonb_agg(inscripcion_id order by inscripcion_id) from ordenadas
      where puntos = (select puntos from punto_corte)), '[]'::jsonb) as empatados
)
select jsonb_build_object(
  'clasificatoria_id', c.id, 'fecha_id', c.fecha_id, 'estado', c.estado,
  'fecha_estado', c.fecha_estado, 'clasifican', c.clasifican,
  'fase_inicial', coalesce((select fase_inicial from public.fechas where id=c.fecha_id),'octavos'),
  'efectivos',least(c.clasifican,(select count(*) from ordenadas where puntos is not null)),
  'puntuados',(select count(*) from ordenadas where puntos is not null),
  'casillas', c.casillas, 'total', d.total, 'completos', d.completos,
  'lista_para_cerrar', coalesce(d.lista, false),
  'jurados_consistentes', coalesce((select min(esperados) > 0
    and min(esperados) = max(esperados) from grupos), false),
  'tandas_total', (select count(*) from public.tandas_clasificatorias t
    join grupos g on g.id = t.grupo_id),
  'tandas_finalizadas', (select count(*) from public.tandas_clasificatorias t
    join grupos g on g.id = t.grupo_id where t.estado = 'finalizada'),
  'filas', coalesce((select jsonb_agg(jsonb_build_object(
    'inscripcion_id', o.inscripcion_id, 'entrada', o.entrada,
    'grupo', o.grupo, 'tanda', o.numero, 'puesto', o.puesto,
    'completa', o.completa, 'puntos', o.puntos,
    'sin_puntuar',o.completa and o.puntos is null,
    'casillas_vacias',exists(select 1 from public.votaciones_clasificatorias v
      cross join lateral jsonb_array_elements(v.puntuaciones) f
      cross join lateral jsonb_array_elements(f->'casillas') p
      where v.tanda_id=o.tanda_id and v.estado='finalizada' and f->>'inscripcion_id'=o.inscripcion_id and p='null'::jsonb),
    'jurados_esperados', o.esperados, 'jurados_finalizados', o.jurados_finalizados,
    'detalle_jurados', o.detalle_jurados)
    order by o.completa desc, o.puntos desc nulls last,
      o.entrada ->> 'nombre', o.inscripcion_id) from ordenadas o), '[]'::jsonb),
  'corte', jsonb_build_object('puntos', k.puntos, 'directos', k.directos,
    'empatados', k.empatados, 'cupos', least(c.clasifican,(select count(*) from ordenadas where puntos is not null)) - jsonb_array_length(k.directos),
    'requiere_desempate', coalesce(d.lista, false)
      and jsonb_array_length(k.empatados) > least(c.clasifican,(select count(*) from ordenadas where puntos is not null)) - jsonb_array_length(k.directos)),
  'version', md5(jsonb_build_object('configuracion', to_jsonb(c),
    'grupos', (select jsonb_agg(to_jsonb(g) order by g.id) from grupos g),
    'jurados', (select jsonb_agg(to_jsonb(j) order by j.grupo_id, j.jurado_id)
      from public.jurados_clasificatorias j join grupos g on g.id = j.grupo_id),
    'tandas', (select jsonb_agg(to_jsonb(t) order by t.id)
      from public.tandas_clasificatorias t join grupos g on g.id = t.grupo_id),
    'votos', (select jsonb_agg(to_jsonb(v) order by v.id)
      from public.votaciones_clasificatorias v
      join public.tandas_clasificatorias t on t.id = v.tanda_id
      join grupos g on g.id = t.grupo_id))::text)
)
from configuracion c cross join disponibilidad d cross join corte k;
$$;

revoke all on function private.asignar_cupo_planilla(), private.cupo_pendiente_clasi(uuid,uuid) from public,anon,authenticated;
revoke all on function public.jurados_reemplazables_clasi(uuid), public.reemplazar_jurado_clasi(uuid,text,uuid,uuid),
  public.guardar_votacion_clasificatoria(uuid,jsonb,integer,boolean) from public,anon,authenticated;
grant execute on function public.jurados_reemplazables_clasi(uuid), public.reemplazar_jurado_clasi(uuid,text,uuid,uuid),
  public.guardar_votacion_clasificatoria(uuid,jsonb,integer,boolean) to authenticated;
notify pgrst, 'reload schema';
commit;
