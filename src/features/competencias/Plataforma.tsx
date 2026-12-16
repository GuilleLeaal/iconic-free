import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useSearchParams } from 'react-router';
import { supabase } from '../../lib/supabase';
import FechasPage from '../fechas/FechasPage';
import JuradoPage from '../clasificatorias/JuradoPage';
import Administracion from './Administracion';
import { ContextoCompetencia } from './ContextoCompetencia';
import type { Competencia } from './ContextoCompetencia';
import { identidadDeCompetencia } from './identidadCompetencia';
import './competencias.css';
import { ArrowLeft, CalendarDays, ClipboardList, ShieldCheck, UserRound, UsersRound } from 'lucide-react';

type Accesos = { administrador: boolean; competencias: Competencia[] };
type Invitacion = { id: string; competencia: string; rol: string; vence_en: string };
type WorkspaceContext = { competitionId: string | null; role: 'organizacion' | 'jurado'; admin: boolean };
function readWorkspaceContext(userId: string): WorkspaceContext | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(`iconic:workspace:${userId}`) ?? 'null');
    return value && (value.competitionId === null || typeof value.competitionId === 'string') &&
      ['organizacion', 'jurado'].includes(value.role) && typeof value.admin === 'boolean' ? value : null;
  } catch { return null; }
}
export default function Plataforma({ usuarioId, nombre }: { usuarioId: string; nombre: string }) {
  const [parametros, setParametros] = useSearchParams();
  const [savedContext] = useState(() => readWorkspaceContext(usuarioId));
  const [accesos, setAccesos] = useState<Accesos | null>(null);
  const [seleccion, setSeleccion] = useState<Competencia | null>(null);
  const [rol, setRol] = useState<'organizacion' | 'jurado'>(savedContext?.role ?? 'organizacion');
  const [admin, setAdmin] = useState(savedContext?.admin ?? false);
  const [invitaciones, setInvitaciones] = useState<Invitacion[]>([]);
  const [errorAccesos, setErrorAccesos] = useState('');
  const [errorInvitaciones, setErrorInvitaciones] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let vigente = true;
    const actualizarAccesos = async () => {
      try {
        const { data, error } = await supabase.rpc('mis_contextos').abortSignal(AbortSignal.timeout(10000));
        if (error || !data) throw error ?? new Error('Accesos inválidos.');
        if (!vigente) return;
        const contextos: Accesos = data;
        setErrorAccesos('');
        setAccesos(contextos);
        setSeleccion(actual => {
          const autorizado = contextos.competencias.find(c => c.id === (actual?.id ?? savedContext?.competitionId));
          return autorizado ?? (contextos.administrador && actual ? actual : contextos.competencias[0] ?? null);
        });
      } catch {
        if (vigente) setErrorAccesos('No pudimos actualizar tus accesos. Intentá nuevamente.');
      }
    };
    const actualizarInvitaciones = async () => {
      try {
        const { data, error } = await supabase.rpc('mis_invitaciones').abortSignal(AbortSignal.timeout(10000));
        if (error || !Array.isArray(data)) throw error ?? new Error('Invitaciones inválidas.');
        if (!vigente) return;
        setInvitaciones(data);
        setErrorInvitaciones('');
      } catch {
        if (vigente) setErrorInvitaciones('No pudimos actualizar tus invitaciones.');
      }
    };
    void actualizarAccesos();
    void actualizarInvitaciones();
    return () => { vigente = false; };
  }, [revision, savedContext]);
  useEffect(() => {
    if (!accesos) return;
    try {
      const context: WorkspaceContext = { competitionId: seleccion?.id ?? null, role: rol, admin };
      sessionStorage.setItem(`iconic:workspace:${usuarioId}`, JSON.stringify(context));
    } catch { /* Losing browser storage must not block the authorized workspace. */ }
  }, [accesos, seleccion?.id, rol, admin, usuarioId]);
  useEffect(() => {
    const refrescar = () => setRevision(r => r + 1);
    const timer = window.setInterval(refrescar, 30000);
    window.addEventListener('focus', refrescar);
    return () => { clearInterval(timer); window.removeEventListener('focus', refrescar); };
  }, []);
  function cambiarCompetencia(competencia: Competencia | null) {
    if (competencia?.id !== seleccion?.id && (parametros.has('fecha') || parametros.has('vista'))) {
      const siguientes = new URLSearchParams(parametros);
      siguientes.delete('fecha');
      siguientes.delete('vista');
      setParametros(siguientes, { replace: true });
    }
    setSeleccion(competencia);
    setAdmin(false);
  }

  if (!accesos) return <section className="panel"><p role={errorAccesos ? 'alert' : 'status'}>{errorAccesos || 'Verificando competencias autorizadas…'}</p><button className="boton boton-secundario" onClick={() => setRevision(r => r + 1)}>Actualizar accesos</button></section>;
  const rolActual = seleccion?.organizacion && (rol === 'organizacion' || !seleccion.jurado) ? 'organizacion' : 'jurado';
  const mostrarAdmin = Boolean(admin && (accesos.administrador || seleccion?.organizacion));
  const nombreCompetencia = seleccion?.nombre;
  const identidad = nombreCompetencia ? identidadDeCompetencia(nombreCompetencia) : undefined;
  const estiloIdentidad = identidad ? {
    '--espacio-acento': identidad.acento,
    '--espacio-fondo': identidad.fondo,
  } as CSSProperties : undefined;
  const avatar = identidad
    ? <img src={identidad.logo} alt="" width={42} height={42} />
    : nombreCompetencia?.slice(0, 2).toUpperCase() ?? 'UY';
  return <div className="workspace" data-identidad-competencia={identidad?.marca} style={estiloIdentidad}>
    <aside className="workspace-sidebar" aria-label="Navegación principal">
      <div className="identidad-competencia">
        <span className="avatar-competencia" aria-hidden="true">{avatar}</span>
        <div><span className="micro-etiqueta">COMPETENCIA</span><h2>{nombreCompetencia ?? 'Competencias'}</h2></div>
      </div>
      <label className="campo selector-contexto"><span>Competencia activa</span><select value={seleccion?.id ?? ''} onChange={e => cambiarCompetencia(accesos.competencias.find(c => c.id === e.target.value) ?? null)}>
        {!seleccion && <option value="">Elegí una competencia</option>}
        {seleccion && !accesos.competencias.some(c => c.id === seleccion.id) && <option value={seleccion.id}>{seleccion.nombre}</option>}
        {accesos.competencias.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
      </select></label>
      {seleccion?.organizacion && seleccion.jurado && <label className="campo selector-rol"><span>Actuar como</span><select value={rolActual} onChange={e => setRol(e.target.value as 'organizacion' | 'jurado')}><option value="organizacion">Organización</option><option value="jurado">Jurado</option></select></label>}
      <nav className="workspace-nav" aria-label="Navegación principal">
        {seleccion && <button type="button" className={!mostrarAdmin ? 'workspace-nav-activa' : ''} aria-current={!mostrarAdmin ? 'page' : undefined} onClick={() => setAdmin(false)}>
          {rolActual === 'organizacion' ? <CalendarDays size={19} /> : <ClipboardList size={19} />}<span>{rolActual === 'organizacion' ? 'Fechas' : 'Mis planillas'}<small>{rolActual === 'organizacion' ? 'Ediciones y organización' : 'Tus grupos asignados'}</small></span>
        </button>}
        {(accesos.administrador || seleccion?.organizacion) && <button type="button" className={mostrarAdmin ? 'workspace-nav-activa' : ''} aria-current={mostrarAdmin ? 'page' : undefined} aria-label={accesos.administrador ? 'Administración global' : 'Administrar cuentas'} onClick={() => setAdmin(true)}>
          {accesos.administrador ? <ShieldCheck size={19} /> : <UsersRound size={19} />}<span>{accesos.administrador ? 'Administración global' : 'Administrar cuentas'}<small>Personas y permisos</small></span>
        </button>}
      </nav>
      <div className="workspace-cuenta"><span className="avatar-usuario"><UserRound size={17} /></span><div><strong>{nombre}</strong><span>Cuenta personal</span></div></div>
    </aside>
    <div className="workspace-main">
      <div className="workspace-ubicacion">
        <span className="workspace-ruta">
          {nombreCompetencia && <span className="avatar-competencia avatar-competencia-movil" aria-hidden="true">{avatar}</span>}
          <span>COMPETENCIAS <span className="workspace-separador" aria-hidden="true">/</span> {nombreCompetencia ?? 'Plataforma'}</span>
        </span>
        <span className="insignia-acceso">{accesos.administrador ? 'Administrador' : rolActual === 'organizacion' ? 'Organización' : 'Jurado'}</span>
      </div>
      {mostrarAdmin && seleccion && <button type="button" className="boton boton-texto volver-competencia" onClick={() => setAdmin(false)}><ArrowLeft size={16} />Volver a la competencia</button>}
    {invitaciones.length > 0 && <section className="panel invitaciones-personales"><div className="titulo-seccion"><h2>Tenés una invitación</h2><p className="texto-secundario">Aceptá para acceder con tu cuenta personal.</p></div>{invitaciones.map(i => <div className="invitacion-personal" key={i.id}><div><strong>{i.competencia}</strong><p className="texto-secundario">{i.rol === 'organizacion' ? 'Organización' : 'Jurado'} · Vence {new Date(i.vence_en).toLocaleDateString('es-UY')}</p></div><button className="boton boton-principal" onClick={async () => {
      const { error } = await supabase.rpc('aceptar_invitacion', { p_id: i.id });
      if (error) setErrorInvitaciones(error.message); else setRevision(r => r + 1);
    }}>Aceptar vínculo</button></div>)}</section>}
    {(errorAccesos || errorInvitaciones) && <div className="panel">
      {errorAccesos && <p className="mensaje-error" role="alert">{errorAccesos}</p>}
      {errorInvitaciones && <p className="mensaje-error" role="alert">{errorInvitaciones}</p>}
      <button className="boton boton-secundario" onClick={() => setRevision(r => r + 1)}>Actualizar accesos</button>
    </div>}
    {mostrarAdmin ? <Administracion key={`${seleccion?.id}:admin`} global={accesos.administrador} competencia={seleccion} usuarioActualId={usuarioId} onElegir={cambiarCompetencia} onCompetenciaEliminada={id => { setSeleccion(actual => actual?.id === id ? null : actual); setRevision(r => r + 1); }} onActualizar={() => setRevision(r => r + 1)} />
      : seleccion ? <ContextoCompetencia.Provider key={`${usuarioId}:${seleccion.id}:${rolActual}`} value={{ competencia: seleccion, usuarioId }}>
        {rolActual === 'organizacion' ? <FechasPage /> : <JuradoPage juradoId={usuarioId} nombre={nombre} competenciaId={seleccion.id} />}
      </ContextoCompetencia.Provider> : <section className="panel"><p>No tenés vínculos activos. Aceptá una invitación o solicitá acceso a organización.</p>{accesos.administrador && <button className="boton boton-principal" onClick={() => setAdmin(true)}>Gestionar competencias</button>}</section>}
    </div>
  </div>;
}
