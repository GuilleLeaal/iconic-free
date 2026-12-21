begin;

alter table public.inscripciones add column preclasificada boolean not null default false;

create function public.reabrir_planilla_clasificatoria(p_tanda_id uuid, p_version integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_fecha public.fechas%rowtype; v_clasi public.clasificatorias%rowtype;
  v_tanda public.tandas_clasificatorias%rowtype; v_cupo uuid; v_version integer;
begin
  select * into v_fecha from public.fechas
    where id = private.fecha_recurso('tanda', p_tanda_id) for update;
  select c.* into v_clasi from public.clasificatorias c
    join public.grupos_clasificatorias g on g.clasificatoria_id = c.id
    join public.tandas_clasificatorias t on t.grupo_id = g.id
    where t.id = p_tanda_id for update of c;
  select * into v_tanda from public.tandas_clasificatorias where id = p_tanda_id for update;
  if not private.jurado_grupo(v_tanda.grupo_id) then
    raise exception 'No tenés esta tanda asignada o tu acceso fue revocado.';
  end if;
  if v_fecha.estado <> 'en_curso' or v_clasi.estado <> 'en_curso' then
    raise exception 'Las clasificatorias ya cerraron. No se puede reabrir la planilla.';
  end if;
  select coalesce(j.cupo_id, j.jurado_id) into v_cupo from public.jurados_clasificatorias j
    where j.grupo_id = v_tanda.grupo_id and j.jurado_id = auth.uid();
  update public.votaciones_clasificatorias
    set estado = 'borrador', finalizado_en = null, actualizado_en = now(), version = version + 1
    where tanda_id = p_tanda_id and jurado_id = auth.uid() and estado = 'finalizada'
      and coalesce(cupo_id, jurado_id) = v_cupo and version = p_version
    returning version into v_version;
  if not found then raise exception 'La planilla no está finalizada o cambió. Actualizá antes de reintentar.'; end if;
  -- La primera finalización sigue fijando los participantes de la tanda.
  update public.tandas_clasificatorias set estado = 'en_curso', version = version + 1
    where id = p_tanda_id and estado = 'finalizada';
  return v_version;
end;
$$;

create function private.exigir_preclasificacion_editable(p_fecha_id uuid) returns public.fechas
language plpgsql security definer set search_path = '' as $$
declare f public.fechas%rowtype;
begin
  perform private.exigir_organizacion_fecha(p_fecha_id);
  select * into f from public.fechas where id = p_fecha_id for update;
  if f.estado not in ('borrador', 'inscripciones')
    or exists (select 1 from public.sorteos where fecha_id = f.id and vigente) then
    raise exception 'Los preclasificados se definen antes de preparar las clasificatorias o el sorteo.';
  end if;
  return f;
end;
$$;

create function public.crear_inscripcion_preclasificada(p_fecha_id uuid, p_nombre text, p_integrantes text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.exigir_preclasificacion_editable(p_fecha_id);
  v_id := private.crear_inscripcion_sin_armado(p_fecha_id, p_nombre, p_integrantes);
  update public.inscripciones set preclasificada = true where id = v_id;
  return v_id;
end;
$$;

create function private.quitar_inscripcion_del_armado(p_fecha_id uuid, p_inscripcion_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.armados_clasificatorias%rowtype; grupos jsonb;
begin
  select * into a from public.armados_clasificatorias where fecha_id = p_fecha_id;
  if not exists (
    select 1 from jsonb_array_elements(a.grupos) g
    cross join lateral jsonb_array_elements(g->'tandas') t
    where (t->'posiciones') ? p_inscripcion_id::text
  ) then return; end if;
  select jsonb_agg(jsonb_set(g.v, '{tandas}', coalesce((select jsonb_agg(jsonb_set(t.v, '{posiciones}',
    (select jsonb_agg(case when p.v = to_jsonb(p_inscripcion_id) then 'null'::jsonb else p.v end order by p.n)
     from jsonb_array_elements(t.v->'posiciones') with ordinality p(v,n))) order by t.n)
    from jsonb_array_elements(g.v->'tandas') with ordinality t(v,n)), '[]'::jsonb)) order by g.n)
    into grupos from jsonb_array_elements(a.grupos) with ordinality g(v,n);
  perform public.guardar_armado_clasificatorias(p_fecha_id, a.version, grupos);
end;
$$;

create function public.marcar_preclasificada(p_id uuid, p_version integer, p_preclasificada boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare f public.fechas%rowtype; i public.inscripciones%rowtype;
begin
  f := private.exigir_preclasificacion_editable(private.fecha_recurso('inscripcion', p_id));
  select * into i from public.inscripciones where id = p_id for update;
  if not found or not i.activa or p_version is distinct from i.version then
    raise exception 'La inscripción cambió. Actualizá el listado antes de continuar.';
  end if;
  if p_preclasificada is null then raise exception 'Indicá si pasa directo a eliminatorias.'; end if;
  if i.preclasificada = p_preclasificada then return; end if;
  if f.armado_clasis = 'manual' and not p_preclasificada then
    raise exception 'Ubicá la inscripción en un lugar de una ronda para que vuelva a clasificatorias.';
  end if;
  update public.inscripciones set preclasificada = p_preclasificada, version = version + 1 where id = i.id;
  if f.armado_clasis = 'manual' then perform private.quitar_inscripcion_del_armado(f.id, i.id); end if;
end;
$$;

revoke all on function private.exigir_preclasificacion_editable(uuid), private.quitar_inscripcion_del_armado(uuid,uuid)
  from public,anon,authenticated;
revoke all on function public.reabrir_planilla_clasificatoria(uuid,integer),
  public.crear_inscripcion_preclasificada(uuid,text,text[]), public.marcar_preclasificada(uuid,integer,boolean) from public,anon,authenticated;
grant execute on function public.reabrir_planilla_clasificatoria(uuid,integer),
  public.crear_inscripcion_preclasificada(uuid,text,text[]), public.marcar_preclasificada(uuid,integer,boolean) to authenticated;

create or replace function private.validar_armado_clasificatorias(p_fecha_id uuid, p_grupos jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare f public.fechas%rowtype; g jsonb; t jsonb; lugar jsonb; n integer := 0;
  ids uuid[] := '{}'; rondas uuid[] := '{}'; id_ uuid;
begin
  select * into f from public.fechas where id = p_fecha_id;
  if jsonb_typeof(p_grupos) is distinct from 'array' then raise exception 'El armado no es válido.'; end if;
  if jsonb_array_length(p_grupos) > 3 then raise exception 'Podés agregar hasta tres clasis: A, B y C.'; end if;
  for g in select value from jsonb_array_elements(p_grupos) loop
    n := n + 1;
    if g->>'nombre' is distinct from chr(64+n) or jsonb_typeof(g->'tandas') is distinct from 'array' then
      raise exception 'Los grupos deben conservar el orden A, B y C.';
    end if;
    for t in select value from jsonb_array_elements(g->'tandas') loop
      id_ := (t->>'id')::uuid;
      if id_ is null or id_ = any(rondas) then raise exception 'Las rondas no son válidas.'; end if;
      rondas := array_append(rondas, id_);
      if jsonb_typeof(t->'posiciones') is distinct from 'array' then raise exception 'Los lugares de la ronda no son válidos.'; end if;
      if jsonb_array_length(t->'posiciones') <> f.maximo_tanda then raise exception 'La ronda debe respetar el máximo configurado.'; end if;
      for lugar in select value from jsonb_array_elements(t->'posiciones') loop
        if lugar = 'null'::jsonb then continue; end if;
        if jsonb_typeof(lugar) <> 'string' then raise exception 'La inscripción no es válida.'; end if;
        id_ := (lugar #>> '{}')::uuid;
        if id_ = any(ids) then raise exception 'Un participante no puede ocupar dos lugares.'; end if;
        if not exists (select 1 from public.inscripciones where id = id_ and fecha_id = f.id and activa and not preclasificada) then
          raise exception 'Solo podés ubicar inscripciones activas de esta fecha que vayan a clasificatorias.';
        end if;
        ids := array_append(ids, id_);
      end loop;
    end loop;
  end loop;
  if exists (select 1 from public.inscripciones where fecha_id = f.id and activa and not preclasificada and not (id = any(ids))) then
    raise exception 'Cada inscripción que va a clasificatorias debe tener un lugar en una ronda.';
  end if;
end;
$$;

create or replace function public.inscribir_en_ronda(p_fecha_id uuid, p_version integer, p_tanda_id uuid,
  p_posicion integer, p_nombre text, p_integrantes text[], p_inscripcion_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare grupos jsonb; ruta text[]; id_ uuid; i public.inscripciones%rowtype;
begin
  perform private.exigir_armado_editable(p_fecha_id, p_version);
  select a.grupos into grupos from public.armados_clasificatorias a where fecha_id = p_fecha_id;
  select array[(g.n-1)::text, 'tandas', (t.n-1)::text, 'posiciones', (p_posicion-1)::text] into ruta
    from jsonb_array_elements(grupos) with ordinality g(v,n)
    cross join lateral jsonb_array_elements(g.v->'tandas') with ordinality t(v,n)
    where t.v->>'id' = p_tanda_id::text
      and p_posicion between 1 and jsonb_array_length(t.v->'posiciones');
  if ruta is null then raise exception 'El lugar de la ronda no existe.'; end if;
  if grupos #> ruta <> 'null'::jsonb then raise exception 'Este lugar ya está ocupado. Actualizá la pantalla.'; end if;
  if p_inscripcion_id is null then
    id_ := private.crear_inscripcion_sin_armado(p_fecha_id, p_nombre, p_integrantes);
  else
    select * into i from public.inscripciones where id = p_inscripcion_id and fecha_id = p_fecha_id;
    if not found or (i.activa and not i.preclasificada) then
      raise exception 'Solo podés ubicar una inscripción retirada o preclasificada de esta fecha.';
    end if;
    id_ := i.id;
    if not i.activa then
      perform private.modificar_inscripcion_sin_armado(i.id, i.version, 'reactivar', null, null);
    end if;
    if i.preclasificada then
      update public.inscripciones set preclasificada = false, version = version + 1 where id = i.id;
    end if;
  end if;
  grupos := jsonb_set(grupos, ruta, to_jsonb(id_));
  return public.guardar_armado_clasificatorias(p_fecha_id, p_version, grupos);
end;
$$;

create or replace function public.modificar_inscripcion(p_id uuid, p_version integer, p_accion text,
  p_nombre text default null, p_integrantes text[] default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare f public.fechas%rowtype;
begin
  perform private.exigir_organizacion_fecha(private.fecha_recurso('inscripcion', p_id));
  select f1.* into f from public.fechas f1 join public.inscripciones i on i.fecha_id = f1.id where i.id = p_id for update of f1;
  if f.armado_clasis = 'manual' and p_accion = 'reactivar' then raise exception 'Reincorporá al participante desde un lugar de una ronda.'; end if;
  perform private.modificar_inscripcion_sin_armado(p_id, p_version, p_accion, p_nombre, p_integrantes);
  if f.armado_clasis = 'manual' and p_accion = 'retirar' then
    perform private.quitar_inscripcion_del_armado(f.id, p_id);
  end if;
  return p_id;
end;
$$;

create or replace function public.generar_sorteo(p_fecha_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  f public.fechas%rowtype; s public.sorteos%rowtype; a public.armados_clasificatorias%rowtype;
  preclasificados jsonb; entradas jsonb; directos jsonb; plan jsonb;
  cantidad_pre integer; cantidad_regulares integer; total integer;
  grupos integer; g integer; t integer; n integer; nt integer; base integer; resto integer;
  eg jsonb; et jsonb; gs jsonb := '[]'; ts jsonb; cursor_ integer; grupo jsonb; tanda record;
begin
  perform private.exigir_organizacion_fecha(p_fecha_id);
  select * into f from public.fechas where id = p_fecha_id for update;
  select * into s from public.sorteos where fecha_id = f.id and vigente;
  if found then return to_jsonb(s); end if;
  if f.estado not in ('borrador','inscripciones') then raise exception 'La fecha no admite sortear.'; end if;
  if f.cupos is null then raise exception 'Elegí explícitamente la configuración de esta fecha histórica.'; end if;
  if f.armado_clasis = 'sorteo' and not exists (
    select 1 from public.inscripciones where fecha_id = f.id and activa and preclasificada
  ) then return private.generar_sorteo_automatico(f.id); end if;

  with activas as (
    select i.id, i.preclasificada, jsonb_build_object('id', i.id, 'nombre', i.nombre, 'version', i.version,
      'integrantes', (select jsonb_agg(alias order by orden) from public.inscripcion_integrantes where inscripcion_id = i.id)) as entrada
    from public.inscripciones i where i.fecha_id = f.id and i.activa
  )
  select coalesce(jsonb_agg(entrada order by id) filter (where preclasificada), '[]'),
    coalesce(jsonb_agg(entrada order by random()) filter (where not preclasificada), '[]')
    into preclasificados, entradas from activas;
  cantidad_pre := jsonb_array_length(preclasificados);
  cantidad_regulares := jsonb_array_length(entradas);
  total := cantidad_pre + cantidad_regulares;
  if total < 2 then raise exception 'Necesitás al menos dos inscripciones activas.'; end if;
  if cantidad_pre > f.cupos then
    raise exception 'Hay % preclasificados y % cupos. Elegí un formato con más cupos.', cantidad_pre, f.cupos;
  end if;
  plan := jsonb_build_object('version_algoritmo', 3, 'total', total, 'integrantes_por_equipo', f.integrantes_por_equipo,
    'fase_inicial', f.fase_inicial, 'por_cruce', f.por_cruce, 'clasifican', f.cupos, 'maximo_tanda', f.maximo_tanda,
    'configuracion_version', f.configuracion_version, 'armado_clasis', f.armado_clasis);
  if cantidad_pre > 0 then plan := plan || jsonb_build_object('preclasificados', preclasificados); end if;
  if cantidad_pre = f.cupos or cantidad_regulares = 0
    or (f.armado_clasis = 'sorteo' and total <= f.cupos) then
    directos := case when cantidad_pre = f.cupos then preclasificados else entradas || preclasificados end;
    select jsonb_agg(e order by random()) into et from jsonb_array_elements(directos) e;
    plan := plan || jsonb_build_object('tipo', f.fase_inicial,
      'cruces', private.repartir_cruces(et, case f.fase_inicial when 'octavos' then 8 else 16 end));
  elsif f.armado_clasis = 'manual' then
    select * into a from public.armados_clasificatorias where fecha_id = f.id;
    perform private.validar_armado_clasificatorias(f.id, coalesce(a.grupos, '[]'));
    for grupo in select value from jsonb_array_elements(a.grupos) loop
      ts := '[]'; n := 0;
      for tanda in select value, ordinality from jsonb_array_elements(grupo->'tandas') with ordinality loop
        select jsonb_agg(jsonb_build_object('id', i.id, 'nombre', i.nombre, 'version', i.version,
          'integrantes', (select jsonb_agg(alias order by orden) from public.inscripcion_integrantes where inscripcion_id = i.id)) order by p.n)
          into et from jsonb_array_elements_text(tanda.value->'posiciones') with ordinality p(id,n)
          join public.inscripciones i on i.id = p.id::uuid;
        et := coalesce(et, '[]');
        if jsonb_array_length(et) = 0 then continue; end if;
        n := n + jsonb_array_length(et);
        ts := ts || jsonb_build_array(jsonb_build_object('numero', tanda.ordinality, 'inscripciones', et));
      end loop;
      if n = 0 then continue; end if;
      gs := gs || jsonb_build_array(jsonb_build_object('nombre', grupo->>'nombre', 'total', n, 'tandas', ts));
    end loop;
    plan := plan || jsonb_build_object('tipo', 'clasificatorias', 'total', cantidad_regulares, 'grupos', gs);
  else
    grupos := least(cantidad_regulares, coalesce(f.grupos_clasi, least(3, ceil(cantidad_regulares::numeric/50)::integer)));
    for g in 1..grupos loop
      select jsonb_agg(e order by pos) into eg from jsonb_array_elements(entradas) with ordinality x(e,pos)
        where (pos-1)%grupos = g-1;
      n := jsonb_array_length(eg);
      nt := ceil(n::numeric/f.maximo_tanda)::integer;
      base := n/nt;
      resto := n%nt;
      cursor_ := 0;
      ts := '[]';
      for t in 1..nt loop
        select jsonb_agg(e order by pos) into et from jsonb_array_elements(eg) with ordinality x(e,pos)
          where pos > cursor_ and pos <= cursor_+base+case when t <= resto then 1 else 0 end;
        cursor_ := cursor_+base+case when t <= resto then 1 else 0 end;
        ts := ts || jsonb_build_array(jsonb_build_object('numero', t, 'inscripciones', et));
      end loop;
      gs := gs || jsonb_build_array(jsonb_build_object('nombre', chr(64+g), 'total', n, 'tandas', ts));
    end loop;
    plan := plan || jsonb_build_object('tipo', 'clasificatorias', 'total', cantidad_regulares, 'grupos', gs);
  end if;
  insert into public.sorteos(fecha_id, plan, creado_por, eliminatorias_aleatorias)
    values (f.id, plan, auth.uid(), not f.llave_fija) returning * into s;
  return to_jsonb(s);
end;
$$;

create or replace function public.iniciar_eliminatorias(p_fecha_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare f public.fechas%rowtype; s public.sorteos%rowtype; cruces jsonb;
begin
  perform private.exigir_organizacion_fecha(p_fecha_id);
  select * into f from public.fechas where id = p_fecha_id for update;
  select * into s from public.sorteos where fecha_id = f.id and vigente;
  if not found and f.armado_clasis = 'manual' then
    perform public.generar_sorteo(f.id);
    select * into s from public.sorteos where fecha_id = f.id and vigente;
  end if;
  if s.id is null then raise exception 'Generá el sorteo antes de comenzar.'; end if;
  if exists (select 1 from public.cruces_eliminatorias where sorteo_id = s.id) then return s.id; end if;
  if s.plan->>'tipo' = 'clasificatorias' then raise exception 'Completá y cerrá las clasis primero.'; end if;
  if f.estado not in ('borrador', 'inscripciones') then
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

create or replace function public.configurar_fecha(p_fecha_id uuid,p_configuracion jsonb,p_version integer,p_regenerar boolean default false)
returns integer language plpgsql security definer set search_path = '' as $$
declare f public.fechas%rowtype; fase_ text; por_ integer; modo_ text; grupos_ integer; max_ integer; fija_ boolean; armado_ text;
 nuevo jsonb; anterior jsonb; clasi public.clasificatorias%rowtype; sorteo public.sorteos%rowtype; solo_cupo boolean;
begin
 perform private.exigir_organizacion_fecha(p_fecha_id);
 select * into f from public.fechas where id=p_fecha_id for update;
 armado_:=coalesce(p_configuracion->>'armado_clasis',f.armado_clasis);
 if armado_ not in ('sorteo','manual') then raise exception 'Elegí sorteo o armado manual.';end if;
 fase_:=p_configuracion->>'fase_inicial';por_:=(p_configuracion->>'por_cruce')::integer;
 modo_:=p_configuracion->>'clasis_modo';grupos_:=(p_configuracion->>'grupos_clasi')::integer;
 max_:=(p_configuracion->>'maximo_tanda')::integer;fija_:=(p_configuracion->>'llave_fija')::boolean;
 if fase_ is null or fase_ not in ('octavos','dieciseisavos') or por_ is null or por_ not between 2 and 4
   or modo_ is null or modo_ not in ('automaticas','siempre') or max_ is null or max_ not between 1 and 6
   or (grupos_ is not null and grupos_ not between 1 and 3) or fija_ is null then raise exception 'Configuración incompatible.';end if;
 nuevo:=jsonb_build_object('fase_inicial',fase_,'por_cruce',por_,'clasis_modo',modo_,'grupos_clasi',grupos_,'maximo_tanda',max_,'llave_fija',fija_,'armado_clasis',armado_);
 anterior:=jsonb_build_object('fase_inicial',f.fase_inicial,'por_cruce',f.por_cruce,'clasis_modo',f.clasis_modo,'grupos_clasi',f.grupos_clasi,'maximo_tanda',f.maximo_tanda,'llave_fija',f.llave_fija,'armado_clasis',f.armado_clasis);
 if armado_ is distinct from f.armado_clasis and exists(select 1 from public.inscripciones where fecha_id=f.id and activa) then
   raise exception 'Elegí el modo de clasis antes de inscribir participantes.';end if;
 if armado_='manual' and exists(select 1 from public.armados_clasificatorias where fecha_id=f.id)
   and (max_ is distinct from f.maximo_tanda or grupos_ is distinct from f.grupos_clasi) then
   raise exception 'El máximo por ronda se define antes de preparar el armado manual.';end if;
 if nuevo=anterior then return f.configuracion_version;end if;
 if p_version is distinct from f.configuracion_version then raise exception 'La configuración cambió. Actualizá antes de guardar.';end if;
 if f.estado in ('finalizada','archivada') or exists(select 1 from public.cierres_clasificatorias c join public.clasificatorias cl on cl.id=c.clasificatoria_id where cl.fecha_id=f.id)
   or exists(select 1 from public.cruces_eliminatorias c join public.sorteos s on s.id=c.sorteo_id where s.fecha_id=f.id and s.vigente and c.resolucion='manual') then
   raise exception 'El cierre de clasis o una batalla disputada bloquea el cambio de formato.';
 end if;
 select * into sorteo from public.sorteos where fecha_id=f.id and vigente;
 select * into clasi from public.clasificatorias where sorteo_id=sorteo.id for update;
 solo_cupo:=(nuevo-'por_cruce')=(anterior-'por_cruce');
 if clasi.id is not null then
   if not solo_cupo then raise exception 'Durante clasis solo podés ajustar el tipo de cruce y sus cupos. Se conservan grupos, jurados, tandas y puntos.';end if;
   if jsonb_array_length(coalesce(sorteo.plan->'preclasificados','[]')) > (case fase_ when 'octavos' then 8 else 16 end)*por_ then
     raise exception 'El formato tiene menos cupos que preclasificados.';
   end if;
   update public.clasificatorias set clasifican=(case fase_ when 'octavos' then 8 else 16 end)*por_ where id=clasi.id;
   update public.sorteos set plan=plan||jsonb_build_object('clasifican',(case fase_ when 'octavos' then 8 else 16 end)*por_,
     'por_cruce',por_,'configuracion_version',f.configuracion_version+1) where id=sorteo.id;
   -- No se cancelan clasis al aumentar cupos. La nueva versión invalida el corte.
 elsif sorteo.id is not null then
   if not coalesce(p_regenerar,false) then raise exception 'El cambio invalida el sorteo pendiente y sus pases libres. Confirmá su regeneración; el anterior queda en el historial.';end if;
   update public.sorteos set vigente=false,cancelado_por=auth.uid(),cancelado_en=now() where id=sorteo.id;
 end if;
 insert into public.historial_configuracion_fecha(fecha_id,antes,despues,usuario_id) values(f.id,anterior||jsonb_build_object('sorteo',to_jsonb(sorteo)),nuevo,auth.uid());
 update public.fechas set fase_inicial=fase_,por_cruce=por_,clasis_modo=modo_,grupos_clasi=grupos_,maximo_tanda=max_,llave_fija=fija_,armado_clasis=armado_,
   configuracion_version=configuracion_version+1,
   estado=case when clasi.id is null and sorteo.id is not null then 'inscripciones' else estado end
 where id=f.id;
 if clasi.id is null and sorteo.id is not null then perform public.generar_sorteo(f.id);end if;
 return f.configuracion_version+1;
end;
$$;

create or replace function private.datos_ranking_clasi(p_clasificatoria_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
with configuracion as (
  select c.*, f.estado as fecha_estado
  from public.clasificatorias c join public.fechas f on f.id = c.fecha_id
  where c.id = p_clasificatoria_id
), cupos as (
  select c.clasifican, coalesce(s.plan->'preclasificados','[]') as preclasificados,
    greatest(c.clasifican - jsonb_array_length(coalesce(s.plan->'preclasificados','[]')), 0) as por_puntaje
  from configuracion c join public.sorteos s on s.id = c.sorteo_id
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
  select r.*, a.*,
    ((select count(*) from grupos) between 1 and 3
      and (select min(esperados) > 0 and min(esperados) = max(esperados) from grupos)
      and r.total = r.distintos
      and r.total = r.completos
      and (r.total > 0 or jsonb_array_length(a.preclasificados) > 0)
      and not exists (select 1 from entradas where tanda_estado <> 'finalizada')) as lista
  from resumen r cross join cupos a
), punto_corte as (
  select o.puntos from ordenadas o cross join disponibilidad d
  where d.lista and d.por_puntaje > 0 and o.puntos is not null order by o.puntos desc, o.inscripcion_id
  offset (select greatest(least(por_puntaje,(select count(*) from ordenadas where puntos is not null)) - 1,0) from cupos) limit 1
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
  'preclasificados', d.preclasificados, 'cupos_por_puntaje', d.por_puntaje,
  'efectivos', jsonb_array_length(d.preclasificados) + least(d.por_puntaje,(select count(*) from ordenadas where puntos is not null)),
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
    'empatados', k.empatados, 'cupos', least(d.por_puntaje,(select count(*) from ordenadas where puntos is not null)) - jsonb_array_length(k.directos),
    'requiere_desempate', coalesce(d.lista, false)
      and jsonb_array_length(k.empatados) > least(d.por_puntaje,(select count(*) from ordenadas where puntos is not null)) - jsonb_array_length(k.directos)),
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

create or replace function public.cerrar_clasificatorias_con_armado(
  p_clasificatoria_id uuid,
  p_version text,
  p_ganadores_desempate uuid[],
  p_nota_desempate text,
  p_modo text,
  p_cruces jsonb
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_fecha_id uuid; v_fecha public.fechas%rowtype;
  v_clasi public.clasificatorias%rowtype;
  v_cierre public.cierres_clasificatorias%rowtype;
  v_ranking jsonb; v_corte jsonb;
  v_seleccion uuid[]; v_guardados uuid[]; v_ids uuid[];
  v_nota text := nullif(trim(p_nota_desempate), '');
  v_cruces jsonb; v_cruce jsonb; v_canonicos jsonb; v_todos uuid[];
  v_clasificados jsonb; v_preclasificados jsonb; v_aleatorios jsonb; v_entradas jsonb;
  v_cantidad integer; v_por_cruce integer;
  i integer;
begin
  if not private.exigir_organizacion_fecha(private.fecha_recurso('clasi',p_clasificatoria_id)) then
    raise exception 'No tenés permiso para cerrar clasificatorias.';
  end if;
  select fecha_id into v_fecha_id from public.clasificatorias where id = p_clasificatoria_id;
  if not found then raise exception 'La clasificatoria no existe.'; end if;
  select * into v_fecha from public.fechas where id = v_fecha_id for update;
  select * into v_clasi from public.clasificatorias where id = p_clasificatoria_id for update;
  if p_modo is null or p_modo not in ('sorteo','puntaje','manual') then raise exception 'Elegí cómo armar los cruces.';end if;
  if p_ganadores_desempate is null or cardinality(p_ganadores_desempate) > 64
    or (cardinality(p_ganadores_desempate) > 0 and array_ndims(p_ganadores_desempate) <> 1)
    or array_position(p_ganadores_desempate, null) is not null then
    raise exception 'La selección del desempate no es válida.';
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_seleccion
    from unnest(p_ganadores_desempate) d(id);
  if cardinality(v_seleccion) <> (select count(distinct id) from unnest(v_seleccion) d(id)) then
    raise exception 'No podés repetir un participante del desempate.';
  end if;
  select * into v_cierre from public.cierres_clasificatorias where clasificatoria_id = v_clasi.id;
  if found then
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_guardados
      from unnest(v_cierre.ganadores_desempate) d(id);
    if p_version = v_cierre.version_consulta and v_seleccion = v_guardados
      and v_nota is not distinct from v_cierre.nota_desempate
      and p_modo = v_cierre.modo_armado and p_cruces is not distinct from v_cierre.solicitud_cruces then
      return v_cierre.sorteo_id;
    end if;
    raise exception 'Las clasis ya fueron cerradas. Actualizá para ver el resultado guardado.';
  end if;
  if v_fecha.estado <> 'en_curso' or v_clasi.estado <> 'en_curso' then
    raise exception 'Las clasificatorias no están en curso.';
  end if;
  if not exists (select 1 from public.sorteos where id = v_clasi.sorteo_id and vigente) then
    raise exception 'El sorteo de esta clasificatoria ya no está vigente.';
  end if;
  if exists (select 1 from public.cruces_eliminatorias where sorteo_id = v_clasi.sorteo_id) then
    raise exception 'Esta fecha ya tiene cruces de eliminatorias. No se modificarán.';
  end if;
  v_ranking := private.datos_ranking_clasi(v_clasi.id);
  if p_version is null or p_version is distinct from v_ranking ->> 'version' then
    raise exception 'La tabla cambió. Actualizá y revisá los resultados antes de cerrar.';
  end if;
  if not (v_ranking ->> 'lista_para_cerrar')::boolean then
    raise exception 'Faltan planillas o tandas por finalizar, o la configuración de los grupos no es válida.';
  end if;
  v_corte := v_ranking -> 'corte';
  if (v_corte ->> 'requiere_desempate')::boolean then
    if cardinality(v_seleccion) <> (v_corte ->> 'cupos')::integer then
      raise exception 'Seleccioná exactamente los % ganadores del repechaje.', v_corte ->> 'cupos';
    end if;
    if exists (select 1 from unnest(v_seleccion) d(id)
      where not (v_corte -> 'empatados') ? id::text) then
      raise exception 'Solo podés elegir participantes empatados en el corte.';
    end if;
    if v_nota is null then raise exception 'Dejá una nota breve sobre el repechaje.'; end if;
  elsif cardinality(v_seleccion) <> 0 or v_nota is not null then
    raise exception 'Esta tabla no requiere desempate en el corte.';
  end if;
  select coalesce(array_agg(id::uuid), '{}'::uuid[]) into v_ids
  from jsonb_array_elements_text(v_corte -> 'directos') d(id);
  if (v_corte ->> 'requiere_desempate')::boolean then
    v_ids := v_ids || v_seleccion;
  else
    select v_ids || coalesce(array_agg(id::uuid), '{}'::uuid[]) into v_ids
      from jsonb_array_elements_text(v_corte -> 'empatados') d(id);
  end if;
  v_preclasificados := v_ranking->'preclasificados';
  select jsonb_agg(f.value -> 'entrada' order by (f.value ->> 'puesto')::integer,
    f.value ->> 'inscripcion_id') into v_clasificados
  from jsonb_array_elements(v_ranking -> 'filas') f(value)
  where (f.value ->> 'inscripcion_id')::uuid = any(v_ids);
  select v_ids || coalesce(array_agg((e->>'id')::uuid), '{}') into v_ids
    from jsonb_array_elements(v_preclasificados) e;
  v_clasificados := coalesce(v_clasificados, '[]') || v_preclasificados;
  if cardinality(v_ids) <> (v_ranking->>'efectivos')::integer then
    raise exception 'La cantidad de clasificados no coincide con los cupos.';
  end if;
  if cardinality(v_ids)<2 then raise exception 'Se necesitan al menos dos inscripciones clasificadas para iniciar eliminatorias.';end if;
  v_cantidad := case v_fecha.fase_inicial when 'dieciseisavos' then 16 else 8 end;
  v_por_cruce := coalesce(v_fecha.por_cruce, ceil(v_clasi.clasifican::numeric / v_cantidad)::integer);
  if cardinality(v_ids) > v_cantidad * v_por_cruce then
    raise exception 'El formato tiene menos cupos que clasificados. Ajustalo antes de cerrar.';
  end if;
  if p_modo = 'puntaje' then
    select coalesce(jsonb_agg(f.value->'entrada' order by (f.value->>'puntos')::numeric desc, f.pos), '[]')
      || v_preclasificados into v_clasificados
      from jsonb_array_elements(v_ranking->'filas') with ordinality f(value,pos)
      where (f.value->>'inscripcion_id')::uuid = any(v_ids);
    select jsonb_agg(jsonb_build_object('numero', n, 'inscripciones', coalesce(
      (select jsonb_agg(e.value->>'id' order by e.pos) from jsonb_array_elements(v_clasificados) with ordinality e(value,pos)
       where e.pos > (n-1)*v_por_cruce and e.pos <= n*v_por_cruce), '[]'::jsonb)) order by n)
      into v_cruces from generate_series(1,v_cantidad) s(n);
    if p_cruces is not null and p_cruces <> v_cruces then raise exception 'La vista previa no coincide con el orden por puntaje. Actualizá los resultados.';end if;
  elsif p_modo = 'sorteo' and p_cruces is null then
    select jsonb_agg(e.value order by random()) into v_aleatorios from jsonb_array_elements(v_clasificados) e(value);
    select jsonb_agg(jsonb_build_object('numero', (c->>'numero')::integer, 'inscripciones',
      coalesce((select jsonb_agg(e->>'id') from jsonb_array_elements(c->'inscripciones') e),'[]')) order by (c->>'numero')::integer)
      into v_cruces from jsonb_array_elements(private.repartir_cruces(v_aleatorios,v_cantidad)) c;
  else
    v_cruces := p_cruces;
  end if;
  if jsonb_typeof(v_cruces) is distinct from 'array' then raise exception 'Completá el armado de los cruces.';end if;
  if jsonb_array_length(v_cruces) <> v_cantidad then raise exception 'La cantidad de cruces no coincide con la fase inicial.';end if;
  v_todos := '{}'; v_canonicos := '[]'; i := 0;
  for v_cruce in select value from jsonb_array_elements(v_cruces) loop
    i := i+1;
    if (v_cruce->>'numero')::integer is distinct from i or jsonb_typeof(v_cruce->'inscripciones') is distinct from 'array' then
      raise exception 'Los cruces deben estar numerados en orden.';end if;
    if jsonb_array_length(v_cruce->'inscripciones') > v_por_cruce then raise exception 'Un cruce supera la cantidad configurada.';end if;
    select coalesce(array_agg(id::uuid), '{}') into v_guardados from jsonb_array_elements_text(v_cruce->'inscripciones') t(id);
    if array_position(v_guardados, null) is not null then raise exception 'Completá o quitá los lugares vacíos del cruce.';end if;
    v_todos := v_todos || v_guardados;
    select coalesce(jsonb_agg(e.value order by ids.pos), '[]') into v_entradas
      from unnest(v_guardados) with ordinality ids(id,pos)
      join jsonb_array_elements(v_clasificados) e(value) on (e.value->>'id')::uuid = ids.id;
    v_canonicos := v_canonicos || jsonb_build_array(jsonb_build_object('numero', i, 'inscripciones', v_entradas));
  end loop;
  if cardinality(v_todos) <> cardinality(v_ids) or
    (select count(distinct id) from unnest(v_todos) t(id)) <> cardinality(v_ids) or
    exists(select 1 from unnest(v_todos) t(id) where not (id = any(v_ids))) then
    raise exception 'Ubicá a cada clasificado una sola vez, sin agregar otros participantes.';end if;
  perform private.crear_cuadro_con_cruces(v_clasi.sorteo_id, v_canonicos);
  insert into public.cierres_clasificatorias(clasificatoria_id, sorteo_id,
    version_consulta, ranking, clasificados, ganadores_desempate, nota_desempate, cerrado_por, modo_armado, solicitud_cruces)
  values (v_clasi.id, v_clasi.sorteo_id, p_version, v_ranking,
    v_clasificados, v_seleccion, v_nota, auth.uid(), p_modo, p_cruces);
  update public.clasificatorias set estado = 'finalizada', finalizado_en = now() where id = v_clasi.id;
  return v_clasi.sorteo_id;
end;
$$;

notify pgrst, 'reload schema';
commit;
