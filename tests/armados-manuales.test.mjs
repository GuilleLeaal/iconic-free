import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { nuevaBase, como } from './database.mjs';
import { buildInitialCrosses, confirmableCrosses } from '../src/features/eliminatorias/initialCrosses.ts';

async function fixture(until = 999) {
  const db = await nuevaBase(until);
  const q = async (sql, args = []) => (await db.query(sql, args)).rows;
  const v = async (sql, args = []) => Object.values((await q(sql, args))[0])[0];
  const rpc = (name, args = []) => v(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')})`, args);
  const admin = randomUUID(), judge = randomUUID(), outsider = randomUUID();
  for (const [id, email] of [[admin, 'admin@manual.test'], [judge, 'judge@manual.test'], [outsider, 'other@manual.test']])
    await q('insert into auth.users(id,email) values($1,$2)', [id, email]);
  const competition = await v("select private.instalar_iconic($1,'admin@manual.test')", [admin]);
  await q("insert into public.vinculos_competencia(competencia_id,usuario_id,rol,estado) values($1,$2,'jurado','activo')", [competition, judge]);
  const asAdmin = fn => como(db, admin, fn);
  const date = (per = 2, phase = 'octavos', manual = true, fixed = false) => asAdmin(() => v("insert into public.fechas(competencia_id,nombre,integrantes_por_equipo,jurados_por_grupo_clasi,armado_clasis,maximo_tanda,por_cruce,fase_inicial,llave_fija) values($1,'Manual',1,1,$2,5,$3,$4,$5) returning id", [competition, manual ? 'manual' : 'sorteo', per, phase, fixed]));
  const layout = f => v('select grupos from public.armados_clasificatorias where fecha_id=$1', [f]);
  const version = f => v('select version from public.armados_clasificatorias where fecha_id=$1', [f]);
  const save = (f, groups, expected) => asAdmin(() => rpc('guardar_armado_clasificatorias', [f, expected, groups]));
  const add = async (f, round, position, alias) => asAdmin(async () => rpc('inscribir_en_ronda', [f, await version(f), round, position, '', [alias]]));
  const prepare = async (per = 2, phase = 'octavos', count = 10, fixed = false) => {
    const f = await date(per, phase, true, fixed);
    const rounds = Array.from({ length: Math.ceil(count / 5) }, () => ({ id: randomUUID(), posiciones: Array(5).fill(null) }));
    await save(f, [{ nombre: 'A', tandas: rounds }], 0);
    for (let i = 0; i < count; i++) await add(f, rounds[Math.floor(i / 5)].id, i % 5 + 1, 'MC ' + i);
    await asAdmin(async () => {
      await rpc('guardar_planilla_fecha', [f, 'clasificatorias', ['Puntos'], 0]);
      await rpc('configurar_jurado_fecha', [f, judge, 'clasi_a', true]);
      await rpc('iniciar_clasificatorias', [f]);
    });
    const batches = await q('select t.* from public.tandas_clasificatorias t join public.grupos_clasificatorias g on g.id=t.grupo_id join public.clasificatorias c on c.id=g.clasificatoria_id where c.fecha_id=$1 order by t.numero', [f]);
    let index = 0;
    for (const t of batches) {
      // Puntajes distintos y empates; el orden de inscripción no coincide con el ranking.
      const points = t.entradas.map(e => ({ inscripcion_id: e.id, casillas: [Math.floor(index++ / 2)] }));
      await como(db, judge, () => rpc('guardar_votacion_clasificatoria', [t.id, points, 0, true]));
    }
    const clasi = await v('select id from public.clasificatorias where fecha_id=$1', [f]);
    const ranking = await asAdmin(() => rpc('consultar_ranking_clasificatoria', [clasi]));
    return { f, clasi, ranking, batches };
  };
  return { db, q, v, rpc, admin, judge, outsider, competition, asAdmin, date, layout, version, save, add, prepare };
}

test('alta en cualquier lugar, rondas incompletas, retiro y reincorporación atómicos y versionados', async () => {
  const s = await fixture(); const { db, q, v, rpc, asAdmin, date, layout, version, save, add, outsider } = s;
  try {
    const f = await date(); const round = randomUUID(), empty = randomUUID();
    await save(f, [{ nombre: 'A', tandas: [{ id: empty, posiciones: Array(5).fill(null) }, { id: round, posiciones: Array(5).fill(null) }] }], 0);
    await assert.rejects(asAdmin(() => rpc('crear_inscripcion', [f, '', ['Fuera']])), /desde un lugar/);
    await add(f, round, 5, 'Último');
    const stale = await version(f);
    await add(f, round, 1, 'Primero');
    await assert.rejects(asAdmin(() => rpc('inscribir_en_ronda', [f, stale, round, 2, '', ['No crear']])), /otro dispositivo/);
    await assert.rejects(add(f, round, 5, 'Ocupado'), /ocupado/);
    await assert.rejects(add(f, round, 2, 'Primero'), /ya está/);
    assert.equal(await v('select count(*)::int from public.inscripciones where fecha_id=$1', [f]), 2);
    assert.equal(await v("select count(*)::int from public.inscripciones_historial h join public.inscripciones i on i.id=h.inscripcion_id where i.fecha_id=$1 and h.accion='creacion'", [f]), 2);
    const groups = await layout(f);
    const currentVersion = await version(f);
    await assert.rejects(como(db, outsider, () => rpc('guardar_armado_clasificatorias', [f, currentVersion, groups])), /permiso|acceso|organiza/);
    await assert.rejects(asAdmin(() => q('update public.armados_clasificatorias set version=99 where fecha_id=$1', [f])), /permission denied/);
    const first = groups[0].tandas[1].posiciones[0];
    const last = groups[0].tandas[1].posiciones[4];
    groups[0].tandas[1].posiciones[2] = first;
    await assert.rejects(save(f, groups, await version(f)), /dos lugares/);
    groups[0].tandas[1].posiciones[2] = null;
    [groups[0].tandas[1].posiciones[0], groups[0].tandas[1].posiciones[4]] = [last, first];
    await save(f, groups, await version(f));
    await asAdmin(() => rpc('modificar_inscripcion', [first, 1, 'retirar']));
    assert.equal((await layout(f))[0].tandas[1].posiciones[4], null);
    await asAdmin(async () => rpc('inscribir_en_ronda', [f, await version(f), round, 3, '', [], first]));
    assert.equal((await layout(f))[0].tandas[1].posiciones[2], first);
    assert.equal(await v('select count(*)::int from public.inscripciones where fecha_id=$1 and activa', [f]), 2);
    // Sin jurados/planilla, iniciar revierte también la preparación del sorteo.
    await assert.rejects(asAdmin(() => rpc('iniciar_clasificatorias', [f])), /planilla/);
    assert.equal(await v('select count(*)::int from public.sorteos where fecha_id=$1', [f]), 0);
    await asAdmin(async () => {
      await rpc('guardar_planilla_fecha', [f, 'clasificatorias', ['Puntos'], 0]);
      await rpc('configurar_jurado_fecha', [f, s.judge, 'clasi_a', true]);
      await rpc('iniciar_clasificatorias', [f]);
      await rpc('iniciar_clasificatorias', [f]);
    });
    const batches = await q('select t.* from public.tandas_clasificatorias t join public.grupos_clasificatorias g on g.id=t.grupo_id join public.clasificatorias c on c.id=g.clasificatoria_id where c.fecha_id=$1', [f]);
    assert.equal(batches.length, 1); assert.equal(batches[0].numero, 2);
    assert.deepEqual(batches[0].entradas.map(e => e.nombre), ['Último', 'Primero']);
    await assert.rejects(save(f, groups, await version(f)), /no admite/);
    await assert.rejects(add(f, round, 2, 'Tarde'), /no admite/);
  } finally { await db.close(); }
});

test('cruces consecutivos por puntaje en duelos, triangulares y cuadrangulares; confirma exactamente la vista previa', async () => {
  const { db, prepare, asAdmin, rpc, q } = await fixture();
  try {
    for (const [per, phase] of [[2, 'octavos'], [3, 'octavos'], [4, 'dieciseisavos']]) {
      const { f, clasi, ranking } = await prepare(per, phase);
      const ids = ranking.filas.map(row => row.inscripcion_id);
      const crosses = Array.from({ length: phase === 'octavos' ? 8 : 16 }, (_, i) => ({ numero: i + 1, inscripciones: ids.slice(i * per, (i + 1) * per) }));
      const reversed = structuredClone(crosses); reversed[0].inscripciones.reverse();
      await assert.rejects(asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'puntaje', reversed])), /no coincide/);
      await asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'puntaje', crosses]));
      await asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'puntaje', crosses]));
      const stored = await q('select numero,entradas from public.cruces_eliminatorias where fecha_id=$1 and fase=$2 order by numero', [f, phase]);
      assert.deepEqual(stored.map(c => ({ numero: c.numero, inscripciones: c.entradas.map(e => e.id) })), crosses);
      assert.ok(stored.some(c => c.entradas.length === 0));
    }
  } finally { await db.close(); }
});

test('armado manual solo admite clasificados una vez y conserva ganadores, llave fija y permisos', async () => {
  const { db, prepare, asAdmin, rpc, q, v, outsider } = await fixture();
  try {
    const { f, clasi, ranking } = await prepare(3, 'octavos', 10, true);
    const ids = ranking.filas.map(row => row.inscripcion_id).reverse();
    const crosses = Array.from({ length: 8 }, (_, i) => ({ numero: i + 1, inscripciones: ids.slice(i * 3, i * 3 + 3) }));
    const duplicated = structuredClone(crosses); duplicated[1].inscripciones[0] = ids[0];
    await assert.rejects(asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'manual', duplicated])), /cada clasificado/);
    const missing = structuredClone(crosses); missing[0].inscripciones.pop();
    await assert.rejects(asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'manual', missing])), /cada clasificado/);
    const foreign = structuredClone(crosses); foreign[0].inscripciones[0] = randomUUID();
    await assert.rejects(asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'manual', foreign])), /cada clasificado/);
    await assert.rejects(como(db, outsider, () => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'manual', crosses])), /permiso|acceso|organiza/);
    assert.equal(await v('select count(*)::int from public.cruces_eliminatorias where fecha_id=$1', [f]), 0);
    await asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'manual', crosses]));
    const stored = await q("select * from public.cruces_eliminatorias where fecha_id=$1 and fase='octavos' order by numero", [f]);
    assert.deepEqual(stored.map(c => c.entradas.map(e => e.id)), crosses.map(c => c.inscripciones));
    await asAdmin(() => rpc('confirmar_ganador_cruce', [stored[0].id, stored[0].entradas[1].id, stored[0].version]));
    assert.equal(await v('select ganador_id from public.cruces_eliminatorias where id=$1', [stored[0].id]), stored[0].entradas[1].id);
    const next = await q("select entradas from public.cruces_eliminatorias where fecha_id=$1 and fase='cuartos' order by numero", [f]);
    assert.ok(next[0].entradas.some(e => e.id === stored[0].entradas[1].id));
    await assert.rejects(asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'sorteo', crosses])), /ya fueron cerradas/);
    for (const signature of ['private.crear_inscripcion_sin_armado(uuid,text,text[])', 'private.modificar_inscripcion_sin_armado(uuid,integer,text,text,text[])', 'private.generar_sorteo_automatico(uuid)', 'private.iniciar_clasificatorias_preparadas(uuid)'])
      assert.equal(await v("select has_function_privilege('authenticated',$1,'execute')", [signature]), false);
  } finally { await db.close(); }
});

test('vista previa del cliente respeta formatos, puntajes consecutivos y reparto vigente por sorteo', () => {
  for (const count of [8, 16]) for (const per of [2, 3, 4]) for (const total of [2, count - 1, count * per]) {
    const ids = Array.from({ length: total }, (_, i) => 'id-' + i);
    const byScore = confirmableCrosses(buildInitialCrosses(ids, 'puntaje', per, count));
    assert.deepEqual(byScore.map(c => c.inscripciones), Array.from({ length: count }, (_, i) => ids.slice(i * per, (i + 1) * per)));
    const drawn = confirmableCrosses(buildInitialCrosses(ids, 'sorteo', per, count));
    assert.deepEqual(drawn.flatMap(c => c.inscripciones).sort(), [...ids].sort());
    assert.ok(drawn.every(c => c.inscripciones.length <= per));
    assert.ok(Math.max(...drawn.map(c => c.inscripciones.length)) - Math.min(...drawn.map(c => c.inscripciones.length)) <= 1);
    assert.ok(buildInitialCrosses(ids, 'manual', per, count).every(c => c.inscripciones.every(id => id === null)));
  }
});

test('las eliminatorias directas respetan inscripciones, orden y pases libres del sorteo guardado', async () => {
  const { db, date, asAdmin, q, rpc } = await fixture(33);
  try {
    const guardados = [];
    for (const [fase, cantidad, fijo] of [['octavos', 16, false], ['dieciseisavos', 21, true]]) {
      const f = await date(2, fase, false, fijo);
      const sorteo = await asAdmin(async () => {
        for (let i = 0; i < cantidad; i++) await rpc('crear_inscripcion', [f, '', ['MC ' + i]]);
        return rpc('generar_sorteo', [f]);
      });
      assert.equal(sorteo.plan.tipo, fase);
      guardados.push({ f, fase, sorteo });
    }
    await db.exec(readFileSync('supabase/migrations/034_cruces_guardados_y_reemplazo_jurados.sql', 'utf8'));
    for (const { f, fase, sorteo } of guardados) {
      const esperado = sorteo.plan.cruces.map(c => ({ numero: c.numero, entradas: c.inscripciones }));
      assert.equal(await asAdmin(() => rpc('iniciar_eliminatorias', [f])), sorteo.id);
      assert.equal(await asAdmin(() => rpc('iniciar_eliminatorias', [f])), sorteo.id);
      const cruces = await q('select numero, entradas, estado, ganador_id from public.cruces_eliminatorias where sorteo_id=$1 and fase=$2 order by numero', [sorteo.id, fase]);
      assert.deepEqual(cruces.map(({ numero, entradas }) => ({ numero, entradas })), esperado);
      for (const cruce of cruces.filter(c => c.entradas.length === 1)) {
        assert.equal(cruce.estado, 'resuelto');
        assert.equal(cruce.ganador_id, cruce.entradas[0].id);
      }
    }
  } finally { await db.close(); }
});

test('reemplazar jurados tras la 034 permite cerrar y conserva las planillas y sus autores', async () => {
  const { db, q, v, rpc, judge, outsider, competition, asAdmin } = await fixture(33);
  try {
    const [otro, suplente, ultimo] = Array.from({ length: 3 }, () => randomUUID());
    for (const id of [otro, suplente, ultimo]) {
      await q('insert into auth.users(id,email) values($1,$2)', [id, id + '@manual.test']);
      await q("insert into public.vinculos_competencia(competencia_id,usuario_id,rol,estado) values($1,$2,'jurado','activo')", [competition, id]);
    }
    const f = await asAdmin(() => v("insert into public.fechas(competencia_id,nombre,jurados_por_grupo_clasi) values($1,'Reemplazo',2) returning id", [competition]));
    const clasi = await asAdmin(async () => {
      for (let i = 0; i < 17; i++) await rpc('crear_inscripcion', [f, '', ['MC ' + i]]);
      await rpc('guardar_planilla_fecha', [f, 'clasificatorias', ['Puntos'], 0]);
      for (const id of [judge, otro]) await rpc('configurar_jurado_fecha', [f, id, 'clasi_a', true]);
      await rpc('generar_sorteo', [f]);
      return rpc('iniciar_clasificatorias', [f]);
    });
    const tandas = await q('select t.* from public.tandas_clasificatorias t join public.grupos_clasificatorias g on g.id=t.grupo_id where g.clasificatoria_id=$1 order by t.numero', [clasi]);
    const [primera, segunda, tercera] = tandas;
    const puntuar = (id, tanda, nota, finalizar = true) => como(db, id, () => rpc('guardar_votacion_clasificatoria',
      [tanda.id, tanda.entradas.map(e => ({ inscripcion_id: e.id, casillas: [nota] })), 0, finalizar]));
    const votosDe = id => q('select id,jurado_id,puntuaciones,estado from public.votaciones_clasificatorias where jurado_id=$1 order by id', [id]);
    await puntuar(judge, primera, 0);
    await puntuar(judge, tercera, 4, false);
    const originales = await votosDe(judge);

    await db.exec(readFileSync('supabase/migrations/034_cruces_guardados_y_reemplazo_jurados.sql', 'utf8'));
    const reemplazar = (anterior, nuevo) => asAdmin(() => rpc('reemplazar_jurado_clasi', [f, 'clasi_a', anterior, nuevo]));
    await assert.rejects(reemplazar(judge, suplente), /sin acceso/);
    await asAdmin(() => rpc('cambiar_vinculo', [competition, judge, 'jurado', 'inactivo']));
    assert.deepEqual(await asAdmin(() => q('select * from public.jurados_reemplazables_clasi($1)', [f])), [{ jurado_id: judge, apartado: 'clasi_a' }]);
    assert.deepEqual(await como(db, outsider, () => q('select * from public.jurados_reemplazables_clasi($1)', [f])), []);
    await assert.rejects(como(db, outsider, () => rpc('reemplazar_jurado_clasi', [f, 'clasi_a', judge, suplente])), /permiso/);
    await assert.rejects(reemplazar(judge, otro), /mismo|otro cupo/);
    await assert.rejects(reemplazar(judge, outsider), /vínculo activo/);
    await reemplazar(judge, suplente);
    const paraSuplente = await como(db, suplente, () => rpc('consultar_tandas_jurado', [primera.grupo_id]));
    assert.deepEqual(paraSuplente.tandas.filter(t => t.planilla_cubierta).map(t => t.id), [primera.id]);
    assert.deepEqual(paraSuplente.votos, []);
    await assert.rejects(puntuar(suplente, primera, 3), /planilla finalizada/);
    await assert.rejects(puntuar(judge, segunda, 3), /revocado/);
    await puntuar(suplente, segunda, 1);
    await asAdmin(() => rpc('cambiar_vinculo', [competition, suplente, 'jurado', 'inactivo']));
    await reemplazar(suplente, ultimo);
    await assert.rejects(puntuar(ultimo, segunda, 3), /planilla finalizada/);

    for (const t of tandas) await puntuar(otro, t, 2);
    for (const t of tandas.slice(2)) await puntuar(ultimo, t, 3);
    assert.deepEqual(await votosDe(judge), originales);
    const ranking = await asAdmin(() => rpc('consultar_ranking_clasificatoria', [clasi]));
    assert.equal(ranking.lista_para_cerrar, true);
    assert.equal(ranking.tandas_finalizadas, tandas.length);
    for (const [tanda, autor, nota] of [[primera, judge, 2], [segunda, suplente, 3], [tercera, ultimo, 5]]) {
      const fila = ranking.filas.find(e => e.inscripcion_id === tanda.entradas[0].id);
      assert.equal(fila.puntos, nota);
      assert.equal(fila.jurados_finalizados, 2);
      assert.ok(fila.detalle_jurados.some(j => j.jurado_id === autor));
    }
    assert.equal(ranking.corte.requiere_desempate, true);
    const ganadores = ranking.corte.empatados.slice(0, ranking.corte.cupos);
    await asAdmin(() => rpc('cerrar_clasificatorias_y_sortear_octavos', [clasi, ranking.version, ganadores, 'Repechaje de prueba']));
    assert.equal(await v('select estado from public.clasificatorias where id=$1', [clasi]), 'finalizada');
  } finally { await db.close(); }
});

test('configurar/copia preserva el modo; impide cambios que dejarían inscripciones sin ronda', async () => {
  const { db, rpc, asAdmin, date, save, add, v } = await fixture();
  try {
    const f = await date();
    const cfg = { fase_inicial: 'octavos', por_cruce: 2, clasis_modo: 'automaticas', grupos_clasi: null, maximo_tanda: 6, llave_fija: false, armado_clasis: 'manual' };
    await asAdmin(() => rpc('configurar_fecha', [f, cfg, 1, false]));
    const round = randomUUID();
    await save(f, [{ nombre: 'A', tandas: [{ id: round, posiciones: Array(6).fill(null) }] }], 0);
    await add(f, round, 6, 'Equipo');
    await assert.rejects(asAdmin(() => rpc('configurar_fecha', [f, { ...cfg, armado_clasis: 'sorteo' }, 2, false])), /antes de inscribir/);
    await assert.rejects(asAdmin(() => rpc('configurar_fecha', [f, { ...cfg, maximo_tanda: 5 }, 2, false])), /máximo por ronda/);
    const request = randomUUID();
    const copied = await asAdmin(() => rpc('copiar_configuracion_fecha', [f, 'Copia manual', request]));
    assert.equal(await asAdmin(() => rpc('copiar_configuracion_fecha', [f, 'Copia manual', request])), copied);
    assert.equal(await v('select armado_clasis from public.fechas where id=$1', [copied]), 'manual');
    assert.equal(await v('select maximo_tanda from public.fechas where id=$1', [copied]), 6);
    assert.equal(await v('select count(*)::int from public.armados_clasificatorias where fecha_id=$1', [copied]), 0);
    assert.equal(await v('select count(*)::int from public.inscripciones where fecha_id=$1', [copied]), 0);
  } finally { await db.close(); }
});

test('el corte descuenta los preclasificados para distintos cupos y el repechaje solo define los lugares restantes', async () => {
  const { db, q, rpc, asAdmin, date, judge, outsider } = await fixture();
  try {
    for (const [porCruce, fase, cupos, cantidadPre] of [[3, 'octavos', 24, 4], [2, 'dieciseisavos', 32, 3]]) {
      const fecha = await date(porCruce, fase, false);
      const ordinarios = cupos - cantidadPre + 3;
      const preclasificados = [];
      const puntajes = new Map();
      const { clasi, sorteo } = await asAdmin(async () => {
        for (let i = 0; i < cantidadPre - 1; i++) {
          preclasificados.push(await rpc('crear_inscripcion_preclasificada', [fecha, '', [`Pre ${i}`]]));
        }
        const paraMarcar = await rpc('crear_inscripcion', [fecha, '', ['Pase directo']]);
        await rpc('marcar_preclasificada', [paraMarcar, 1, true]);
        preclasificados.push(paraMarcar);
        const retirado = await rpc('crear_inscripcion_preclasificada', [fecha, '', ['Ausente']]);
        await rpc('modificar_inscripcion', [retirado, 1, 'retirar']);
        for (let i = 0; i < ordinarios; i++) {
          const id = await rpc('crear_inscripcion', [fecha, '', [`MC ${i}`]]);
          puntajes.set(id, (i === 3 ? 2 : i) / 16);
        }
        const sorteo = await rpc('generar_sorteo', [fecha]);
        await assert.rejects(rpc('marcar_preclasificada', [paraMarcar, 2, false]), /antes de preparar/);
        await rpc('guardar_planilla_fecha', [fecha, 'clasificatorias', ['Puntos'], 0]);
        await rpc('configurar_jurado_fecha', [fecha, judge, 'clasi_a', true]);
        return { clasi: await rpc('iniciar_clasificatorias', [fecha]), sorteo };
      });
      await assert.rejects(como(db, outsider, () => rpc('crear_inscripcion_preclasificada', [fecha, '', ['Ajeno']])), /permiso/);
      assert.deepEqual(new Set(sorteo.plan.preclasificados.map(e => e.id)), new Set(preclasificados));
      const tandas = await q('select t.* from public.tandas_clasificatorias t join public.grupos_clasificatorias g on g.id=t.grupo_id where g.clasificatoria_id=$1', [clasi]);
      assert.equal(tandas.flatMap(t => t.entradas).length, ordinarios);
      assert.ok(tandas.every(t => t.entradas.every(e => puntajes.has(e.id))));
      for (const tanda of tandas) {
        await como(db, judge, () => rpc('guardar_votacion_clasificatoria', [tanda.id,
          tanda.entradas.map(e => ({ inscripcion_id: e.id, casillas: [puntajes.get(e.id)] })), 0, true]));
      }
      const ranking = await asAdmin(() => rpc('consultar_ranking_clasificatoria', [clasi]));
      assert.equal(ranking.cupos_por_puntaje, cupos - cantidadPre);
      assert.equal(ranking.efectivos, cupos);
      assert.equal(ranking.corte.directos.length, cupos - cantidadPre - 1);
      assert.equal(ranking.corte.cupos, 1);
      assert.equal(ranking.corte.requiere_desempate, true);
      const [ganador] = ranking.corte.empatados;
      const ids = [...ranking.filas.filter(f => f.inscripcion_id === ganador || ranking.corte.directos.includes(f.inscripcion_id)).map(f => f.inscripcion_id),
        ...ranking.preclasificados.map(e => e.id)];
      const cruces = confirmableCrosses(buildInitialCrosses(ids, 'puntaje', porCruce, cupos / porCruce));
      const sorteoId = await asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [ganador], 'Repechaje', 'puntaje', cruces]));
      const iniciales = await q('select entradas from public.cruces_eliminatorias where sorteo_id=$1 and fase=$2 order by numero', [sorteoId, fase]);
      assert.deepEqual(iniciales.flatMap(c => c.entradas.map(e => e.id)), ids);
    }
  } finally { await db.close(); }
});

test('preclasificar libera su lugar manual y el cuadro directo incluye a todos los preclasificados activos', async () => {
  const { db, q, v, rpc, asAdmin, date, layout, version, save, add } = await fixture();
  try {
    const fecha = await date();
    const round = randomUUID();
    await save(fecha, [{ nombre: 'A', tandas: [{ id: round, posiciones: Array(5).fill(null) }] }], 0);
    await add(fecha, round, 1, 'Desde ronda');
    const primero = (await layout(fecha))[0].tandas[0].posiciones[0];
    const segundo = await asAdmin(() => rpc('crear_inscripcion_preclasificada', [fecha, '', ['Directo']]));
    await asAdmin(() => rpc('marcar_preclasificada', [primero, 1, true]));
    assert.equal((await layout(fecha))[0].tandas[0].posiciones[0], null);
    await asAdmin(async () => rpc('inscribir_en_ronda', [fecha, await version(fecha), round, 2, '', [], segundo]));
    assert.equal(await v('select preclasificada from public.inscripciones where id=$1', [segundo]), false);
    assert.equal((await layout(fecha))[0].tandas[0].posiciones[1], segundo);
    await asAdmin(async () => rpc('marcar_preclasificada', [segundo, await v('select version from public.inscripciones where id=$1', [segundo]), true]));
    const tercero = await asAdmin(() => rpc('crear_inscripcion_preclasificada', [fecha, '', ['Retirado']]));
    await asAdmin(() => rpc('modificar_inscripcion', [tercero, 1, 'retirar']));
    const sorteo = await asAdmin(() => rpc('iniciar_eliminatorias', [fecha]));
    assert.equal(await asAdmin(() => rpc('iniciar_eliminatorias', [fecha])), sorteo);
    const cruces = await q("select entradas from public.cruces_eliminatorias where sorteo_id=$1 and fase='octavos'", [sorteo]);
    assert.deepEqual(new Set(cruces.flatMap(c => c.entradas.map(e => e.id))), new Set([primero, segundo]));

    const llena = await date(2, 'octavos', false);
    await asAdmin(async () => {
      for (let i = 0; i < 17; i++) await rpc('crear_inscripcion_preclasificada', [llena, '', [`Pase ${i}`]]);
      await assert.rejects(rpc('generar_sorteo', [llena]), /17 preclasificados y 16 cupos/);
      const ultimo = await v("select id from public.inscripciones where fecha_id=$1 and nombre='Pase 16'", [llena]);
      await rpc('marcar_preclasificada', [ultimo, 1, false]);
      const { plan } = await rpc('generar_sorteo', [llena]);
      assert.equal(plan.tipo, 'octavos');
      assert.equal(plan.preclasificados.length, 16);
      assert.equal(plan.cruces.flatMap(c => c.inscripciones).length, 16);
      assert.ok(!plan.cruces.some(c => c.inscripciones.some(e => e.id === ultimo)));
    });
  } finally { await db.close(); }
});

test('la fecha finaliza cuando el sorteo de semifinales resuelve al campeón por pase libre', async () => {
  const { db, q, v, rpc, asAdmin, prepare } = await fixture();
  try {
    const { f, clasi, ranking } = await prepare(2, 'octavos', 2);
    const sorteo = await asAdmin(() => rpc('cerrar_clasificatorias_con_armado', [clasi, ranking.version, [], null, 'puntaje', null]));
    const [duelo] = await q("select id, entradas, version from public.cruces_eliminatorias where sorteo_id=$1 and fase='octavos' and numero=1", [sorteo]);
    const ganador = duelo.entradas[0].id;
    await asAdmin(() => rpc('confirmar_ganador_cruce', [duelo.id, ganador, duelo.version]));
    await asAdmin(() => rpc('sortear_fase_eliminatoria', [f, 'cuartos']));
    assert.equal(await v('select estado from public.fechas where id=$1', [f]), 'en_curso');
    await asAdmin(() => rpc('sortear_fase_eliminatoria', [f, 'semifinal']));
    const [final] = await q("select ganador_id, estado, resolucion from public.cruces_eliminatorias where sorteo_id=$1 and fase='final'", [sorteo]);
    assert.deepEqual(final, { ganador_id: ganador, estado: 'resuelto', resolucion: 'automatica' });
    assert.equal(await v('select estado from public.fechas where id=$1', [f]), 'finalizada');
    await asAdmin(() => rpc('sortear_fase_eliminatoria', [f, 'semifinal']));
  } finally { await db.close(); }
});

test('el cierre por plazo toma el día del evento y espera las 48 horas en Uruguay', async () => {
  const { db, q, v, rpc, asAdmin, admin, competition, date } = await fixture(35);
  try {
    const historica = await date();
    await q("update public.fechas set fecha_evento='2000-08-15' where id=$1", [historica]);
    await db.exec(readFileSync('supabase/migrations/036_finalizacion_de_fechas.sql', 'utf8'));
    const estado = f => v('select estado from public.fechas where id=$1', [f]);
    assert.equal(await estado(historica), 'finalizada');

    const enPlazo = await date(2, 'octavos', false);
    const enCurso = await date();
    const futura = await date();
    const indefinida = await date();
    const archivada = await date();
    const eliminada = await date();
    await q("update public.fechas set creado_en='2037-08-01T03:00:00Z', fecha_evento='2037-08-15' where id=any($1::uuid[])", [[enPlazo, enCurso, archivada, eliminada]]);
    await q("update public.fechas set creado_en='2037-08-01T03:00:00Z', fecha_evento='2037-08-18' where id=$1", [futura]);
    await q("update public.fechas set estado='en_curso' where id=$1", [enCurso]);
    await q("update public.fechas set estado='archivada' where id=$1", [archivada]);
    await q("update public.fechas set creado_en='2000-08-01T03:00:00Z' where id=$1", [indefinida]);
    await asAdmin(() => rpc('eliminar_fecha', [eliminada, competition]));
    const finalizar = ahora => v('select private.finalizar_fechas_vencidas($1)', [ahora]);

    await assert.rejects(como(db, admin, () => finalizar('2037-08-17T03:00:00Z')), /permission denied/);
    assert.equal(await finalizar('2037-08-17T02:59:59.999Z'), 0);
    assert.equal(await estado(enPlazo), 'borrador');
    assert.equal(await estado(enCurso), 'en_curso');
    assert.equal(await finalizar('2037-08-17T03:00:00Z'), 2);
    assert.equal(await finalizar('2037-08-17T03:01:00Z'), 0);
    assert.equal(await estado(enPlazo), 'finalizada');
    assert.equal(await estado(enCurso), 'finalizada');
    assert.equal(await estado(futura), 'borrador');
    assert.equal(await estado(indefinida), 'borrador');
    assert.equal(await estado(archivada), 'archivada');
    assert.equal(await estado(eliminada), 'borrador');
    await assert.rejects(asAdmin(() => rpc('crear_inscripcion', [enPlazo, '', ['Fuera de plazo']])), /inscripciones/);
  } finally { await db.close(); }
});

test('una fecha vencida permite completar y corregir el cuadro existente sin reabrirla', async () => {
  const { db, q, v, rpc, asAdmin, date } = await fixture();
  try {
    const f = await date(2, 'octavos', false);
    const sorteo = await asAdmin(async () => {
      for (const alias of ['Luna', 'Norte']) await rpc('crear_inscripcion', [f, '', [alias]]);
      await rpc('generar_sorteo', [f]);
      return rpc('iniciar_eliminatorias', [f]);
    });
    await q("update public.fechas set fecha_evento='2000-08-15' where id=$1", [f]);
    assert.equal(await v('select private.finalizar_fechas_vencidas()'), 1);
    const obtenerFinal = async () => (await q("select * from public.cruces_eliminatorias where sorteo_id=$1 and fase='final'", [sorteo]))[0];
    const estado = () => v('select estado from public.fechas where id=$1', [f]);
    assert.equal(await estado(), 'finalizada');
    await asAdmin(() => rpc('sortear_fase_eliminatoria', [f, 'cuartos']));
    await asAdmin(() => rpc('sortear_fase_eliminatoria', [f, 'semifinal']));
    const final = await obtenerFinal();
    assert.equal(final.entradas.length, 2);
    assert.equal(final.estado, 'pendiente');
    await asAdmin(() => rpc('confirmar_ganador_cruce', [final.id, final.entradas[0].id, final.version]));
    const resuelta = await obtenerFinal();
    assert.equal(resuelta.ganador_id, final.entradas[0].id);
    await asAdmin(() => rpc('deshacer_resultado_cruce', [final.id, resuelta.version]));
    assert.equal(await estado(), 'finalizada');
    const pendiente = await obtenerFinal();
    await asAdmin(() => rpc('confirmar_ganador_cruce', [final.id, final.entradas[1].id, pendiente.version]));
    assert.equal((await obtenerFinal()).ganador_id, final.entradas[1].id);
    assert.equal(await estado(), 'finalizada');
  } finally { await db.close(); }
});

test('sin Cron, la consulta cierra fechas vencidas dentro del alcance del jurado y de organización', async () => {
  const { db, q, v, rpc, asAdmin, judge, outsider, admin, competition, date } = await fixture(36);
  try {
    const anterior = await date();
    const estado = id => v('select estado from public.fechas where id=$1', [id]);
    await q("update public.fechas set fecha_evento='2000-08-19' where id=$1", [anterior]);
    await db.exec(readFileSync('supabase/migrations/037_sincronizar_fechas_vencidas.sql', 'utf8'));
    assert.equal(await estado(anterior), 'finalizada');

    const asignada = await date(2, 'octavos', false);
    const sinAsignar = await date(2, 'octavos', false);
    const futura = await date();
    const sinDia = await date();
    const otraCompetencia = await asAdmin(() => rpc('crear_competencia', ['Otra liga']));
    const ajena = await asAdmin(() => v("insert into public.fechas(competencia_id,nombre,fecha_evento) values($1,'Otra fecha','2000-08-19') returning id", [otraCompetencia]));
    await asAdmin(() => rpc('configurar_jurado_fecha', [asignada, judge, 'clasi_a', true]));
    await q("update public.fechas set fecha_evento='2000-08-19', estado='en_curso' where id=any($1::uuid[])", [[asignada, sinAsignar]]);
    await q("update public.fechas set fecha_evento='2099-08-19' where id=$1", [futura]);
    const sincronizar = (actor, comp = competition) => como(db, actor, () => rpc('sincronizar_fechas_vencidas', [comp]));

    await assert.rejects(sincronizar(outsider), /No tenés acceso/);
    await assert.rejects(sincronizar(judge, otraCompetencia), /No tenés acceso/);
    await assert.rejects(sincronizar(admin, null), /No tenés acceso/);
    assert.equal(await sincronizar(judge), 1);
    assert.equal(await sincronizar(judge), 0);
    assert.equal(await estado(asignada), 'finalizada');
    assert.equal(await estado(sinAsignar), 'en_curso');
    assert.equal(await estado(ajena), 'borrador');

    await q("insert into public.vinculos_competencia(competencia_id,usuario_id,rol,estado) values($1,$2,'organizacion','activo')", [competition, outsider]);
    assert.equal(await sincronizar(outsider), 1);
    assert.equal(await estado(sinAsignar), 'finalizada');
    assert.equal(await estado(ajena), 'borrador');
    assert.equal(await estado(futura), 'borrador');
    assert.equal(await estado(sinDia), 'borrador');
    assert.equal(await v('select private.finalizar_fechas_vencidas()'), 1);
    assert.equal(await estado(ajena), 'finalizada');
  } finally { await db.close(); }
});

test('reabrir una planilla de la 034 conserva los votos y bloquea el cierre hasta volver a finalizar', async () => {
  const { db, q, v, rpc, asAdmin, competition, judge, outsider } = await fixture(34);
  try {
    const otro = randomUUID();
    await q('insert into auth.users(id,email) values($1,$2)', [otro, 'otro-jurado@manual.test']);
    await q("insert into public.vinculos_competencia(competencia_id,usuario_id,rol,estado) values($1,$2,'jurado','activo')", [competition, otro]);
    const { fecha, clasi } = await asAdmin(async () => {
      const fecha = await v("insert into public.fechas(competencia_id,nombre,jurados_por_grupo_clasi,armado_clasis) values($1,'Reapertura',2,'manual') returning id", [competition]);
      const round = randomUUID();
      await rpc('guardar_armado_clasificatorias', [fecha, 0, [{ nombre: 'A', tandas: [{ id: round, posiciones: Array(5).fill(null) }] }]]);
      for (let i = 0; i < 2; i++) await rpc('inscribir_en_ronda', [fecha, i + 1, round, i + 1, '', [`MC ${i}`]]);
      await rpc('guardar_planilla_fecha', [fecha, 'clasificatorias', ['Punto', 'Respuesta'], 0]);
      for (const id of [judge, otro]) await rpc('configurar_jurado_fecha', [fecha, id, 'clasi_a', true]);
      return { fecha, clasi: await rpc('iniciar_clasificatorias', [fecha]) };
    });
    const [tanda] = await q('select t.* from public.tandas_clasificatorias t join public.grupos_clasificatorias g on g.id=t.grupo_id where g.clasificatoria_id=$1', [clasi]);
    const puntos = tanda.entradas.map(e => ({ inscripcion_id: e.id, casillas: [0, null] }));
    const guardar = (id, notas, version) => como(db, id, () => rpc('guardar_votacion_clasificatoria', [tanda.id, notas, version, true]));
    const reabrir = (id, version) => como(db, id, () => rpc('reabrir_planilla_clasificatoria', [tanda.id, version]));
    const ranking = () => asAdmin(() => rpc('consultar_ranking_clasificatoria', [clasi]));
    await guardar(judge, puntos, 0);
    await guardar(otro, puntos, 0);
    const antes = await ranking();
    const [votoOtro] = await q('select * from public.votaciones_clasificatorias where tanda_id=$1 and jurado_id=$2', [tanda.id, otro]);
    assert.equal(antes.lista_para_cerrar, true);
    await db.exec(readFileSync('supabase/migrations/035_preclasificados_y_reapertura.sql', 'utf8'));
    assert.equal((await ranking()).version, antes.version);
    await assert.rejects(reabrir(outsider, 1), /revocado/);
    await assert.rejects(reabrir(judge, 0), /cambió/);
    assert.equal(await reabrir(judge, 1), 2);
    await assert.rejects(reabrir(judge, 1), /cambió/);
    const [voto] = await q('select * from public.votaciones_clasificatorias where tanda_id=$1 and jurado_id=$2', [tanda.id, judge]);
    assert.deepEqual(voto.puntuaciones, puntos);
    assert.equal(voto.estado, 'borrador');
    assert.equal(voto.finalizado_en, null);
    assert.deepEqual(await q('select * from public.votaciones_clasificatorias where id=$1', [votoOtro.id]), [votoOtro]);
    const [reabierta] = await q('select estado, participantes_bloqueados from public.tandas_clasificatorias where id=$1', [tanda.id]);
    assert.deepEqual(reabierta, { estado: 'en_curso', participantes_bloqueados: true });
    const durante = await ranking();
    assert.equal(durante.lista_para_cerrar, false);
    assert.equal(durante.tandas_finalizadas, 0);
    await assert.rejects(asAdmin(() => rpc('cerrar_clasificatorias_y_sortear_octavos', [clasi, antes.version])), /tabla cambió/);
    await assert.rejects(asAdmin(() => rpc('cerrar_clasificatorias_y_sortear_octavos', [clasi, durante.version])), /Faltan planillas/);
    const completados = puntos.map(e => ({ ...e, casillas: [0, 4] }));
    assert.equal(await guardar(judge, completados, 2), 3);
    const final = await ranking();
    assert.equal(final.lista_para_cerrar, true);
    assert.equal(final.tandas_finalizadas, 1);
    assert.ok(final.filas.every(e => e.puntos === 4));
    await asAdmin(() => rpc('cerrar_clasificatorias_y_sortear_octavos', [clasi, final.version]));
    await assert.rejects(reabrir(judge, 3), /ya cerraron/);
    assert.equal(await v('select count(*)::int from public.inscripciones where fecha_id=$1', [fecha]), 2);
  } finally { await db.close(); }
});

test('actualizar 031 a 032 conserva votos, orden y cuadro histórico; el cierre anterior sigue siendo idempotente', async () => {
  const { db, q, v, rpc, asAdmin, competition, judge } = await fixture(31);
  try {
    const f = await asAdmin(() => v("insert into public.fechas(competencia_id,nombre,integrantes_por_equipo,jurados_por_grupo_clasi) values($1,'Histórica',1,1) returning id", [competition]));
    const clasi = await asAdmin(async () => {
      for (let i = 0; i < 17; i++) await rpc('crear_inscripcion', [f, '', ['Histórico ' + i]]);
      await rpc('guardar_planilla_fecha', [f, 'clasificatorias', ['Puntos'], 0]);
      await rpc('configurar_jurado_fecha', [f, judge, 'clasi_a', true]);
      await rpc('generar_sorteo', [f]);
      return rpc('iniciar_clasificatorias', [f]);
    });
    const batches = await q('select t.* from public.tandas_clasificatorias t join public.grupos_clasificatorias g on g.id=t.grupo_id where g.clasificatoria_id=$1 order by numero', [clasi]);
    let index = 0;
    for (const t of batches) await como(db, judge, () => rpc('guardar_votacion_clasificatoria', [t.id, t.entradas.map(e => ({ inscripcion_id: e.id, casillas: [index++ / 4] })), 0, true]));
    const ranking = await asAdmin(() => rpc('consultar_ranking_clasificatoria', [clasi]));
    const closed = await asAdmin(() => rpc('cerrar_clasificatorias_y_sortear_octavos', [clasi, ranking.version, [], null]));
    const before = await q('select * from public.cruces_eliminatorias where fecha_id=$1 order by fase, numero', [f]);
    const votes = await q('select * from public.votaciones_clasificatorias order by id');
    await db.exec(readFileSync('supabase/migrations/032_armados_manuales.sql', 'utf8'));
    assert.deepEqual(await q('select * from public.cruces_eliminatorias where fecha_id=$1 order by fase, numero', [f]), before);
    assert.deepEqual(await q('select * from public.votaciones_clasificatorias order by id'), votes);
    assert.equal(await v('select armado_clasis from public.fechas where id=$1', [f]), 'sorteo');
    assert.equal(await asAdmin(() => rpc('cerrar_clasificatorias_y_sortear_octavos', [clasi, ranking.version, [], null])), closed);
  } finally { await db.close(); }
});
