import { useEffect, useRef, useState } from "react";
import { Link, Route, Routes, useLocation, useNavigate } from 'react-router';
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, LoaderCircle, LogOut, UserRound } from "lucide-react";
import { supabase, enlaceVencido } from "./lib/supabase";
import { useAuth } from "./hooks/useAuth";
import { useSessionTimeout } from "./hooks/useSessionTimeout";
import type { SessionExpiryReason } from "./lib/sessionPolicy";
import SessionWarning from "./components/SessionWarning";
import "./App.css";

import Plataforma from "./features/competencias/Plataforma";
import CompletarAcceso from "./features/competencias/CompletarAcceso";
import MiCuenta from "./features/competencias/MiCuenta";
import InicioPublico from './features/inicio/InicioPublico';
import PresentacionCompetencia, { PaginaPublicaNoEncontrada } from './features/inicio/PresentacionCompetencia';
import logoGoldTransparent from "./assets/brand/logo-gold-transparent.png";


function Marca() {
  return (
    <div className="marca" aria-label="Competencias de freestyle de Uruguay">
      <span className="marca-icono" aria-hidden="true"><img src={logoGoldTransparent} alt="" width={1261} height={1247} /></span>
      <span className="marca-textos"><span className="marca-nombre">COMPETENCIAS</span><span className="marca-subtitulo">FREESTYLE · URUGUAY</span></span>
    </div>
  );
}

function AccionesCuenta({ onCuenta, onSalir }: { onCuenta?: () => void; onSalir: () => void }) {
  const [abierto, setAbierto] = useState(false);
  const controles = useRef<HTMLDivElement>(null);
  const disparador = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!abierto) return;

    function cerrarFuera(event: PointerEvent) {
      if (event.target instanceof Node && !controles.current?.contains(event.target)) setAbierto(false);
    }

    document.addEventListener('pointerdown', cerrarFuera);
    return () => document.removeEventListener('pointerdown', cerrarFuera);
  }, [abierto]);

  function cerrarMenu() {
    if (abierto) disparador.current?.focus();
    setAbierto(false);
  }

  return (
    <div
      className="controles-cuenta"
      ref={controles}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setAbierto(false);
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !abierto) return;
        event.stopPropagation();
        cerrarMenu();
      }}
    >
      <button
        type="button"
        className="boton boton-secundario cuenta-movil"
        ref={disparador}
        aria-expanded={abierto}
        aria-controls="acciones-cuenta"
        onClick={() => setAbierto(actual => !actual)}
      >
        <UserRound size={16} aria-hidden="true" />
        Cuenta
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <div className="acciones-cuenta" id="acciones-cuenta">
        {onCuenta && <button type="button" className="boton boton-secundario" onClick={() => { cerrarMenu(); onCuenta(); }}>
          <UserRound size={17} aria-hidden="true" />
          Mi cuenta
        </button>}
        <button type="button" className="boton boton-secundario" onClick={() => { cerrarMenu(); onSalir(); }}>
          <LogOut size={17} aria-hidden="true" />
          Cerrar sesión
        </button>
      </div>
    </div>
  );
}

function Login({ expirationReason, errorSesion }: {
  expirationReason: SessionExpiryReason | null;
  errorSesion: string | null;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(expirationReason
    ? expirationReason === 'idle' ? 'Tu sesión venció por inactividad. Volvé a ingresar para continuar.' : 'Tu sesión alcanzó las 12 horas. Volvé a ingresar para continuar.'
    : enlaceVencido ? 'El enlace venció o no es válido. Solicitá uno nuevo o ingresá con tu contraseña.' : errorSesion ?? '');
  const [aviso, setAviso] = useState('');

  async function iniciarSesion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (enviando) return;

    setError("");
    setEnviando(true);

    try {
      const { error: authError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (authError) {
        setError(
          authError.code === "invalid_credentials"
            ? "El correo o la contraseña no son correctos."
            : authError.code === "email_not_confirmed"
              ? "Tu correo todavía no está confirmado."
              : "No pudimos iniciar sesión. Revisá tus datos y la conexión.",
        );
      }
    } catch {
      setError("No pudimos conectar. Intentá nuevamente.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <main className="acceso">
      <section className="presentacion">
        <div className="presentacion-marca"><Marca /><Link className="acceso-volver" to="/"><ArrowLeft size={14} aria-hidden="true" />Inicio</Link></div>

        <div className="presentacion-contenido">
          <span className="etiqueta"><span className="punto-vivo" />GESTIÓN DE COMPETENCIAS</span>
          <h1>Competencias<br /><em>de freestyle.</em></h1>
          <p>Administrá fechas, participantes, jurados y resultados.</p>
          <div className="acceso-beneficios"><span><Check size={16} /> Inscripciones y sorteos</span><span><Check size={16} /> Jurados y clasificatorias</span><span><Check size={16} /> Cruces y resultados</span></div>
        </div>

        <span className="presentacion-pie">
          Freestyle · Uruguay
        </span>
      </section>

      <section className="acceso-formulario">
        <div className="tarjeta-login">
          <span className="micro-etiqueta">ACCESO A LA PLATAFORMA</span>
          <h2>Iniciar sesión</h2>
          <p className="texto-secundario">
            Ingresá con tu correo y contraseña.
          </p>

          <form onSubmit={iniciarSesion}>
            <div className="campo">
              <label htmlFor="email">Correo</label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="username"
                placeholder="tu@correo.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={enviando}
                required
              />
            </div>

            <div className="campo">
              <label htmlFor="password">Contraseña</label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder="Tu contraseña"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={enviando}
                required
              />
            </div>

            {error && (
              <p className="mensaje-error" role="alert">
                {error}
              </p>
            )}

            <button
              className="boton boton-principal"
              type="submit"
              disabled={enviando}
            >
              {enviando ? (
                <>
                  <LoaderCircle
                    size={18}
                    className="girando"
                    aria-hidden="true"
                  />
                  Ingresando…
                </>
              ) : (
                <>
                  Ingresar
                  <ArrowRight size={18} aria-hidden="true" />
                </>
              )}
            </button>
          </form>
          <button type="button" className="boton boton-texto recuperar-acceso" disabled={enviando} onClick={async () => {
            if (!email.trim()) { setError('Ingresá tu correo para solicitar un enlace nuevo.'); return; }
            setEnviando(true); setError(''); setAviso('');
            const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo: window.location.origin });
            setEnviando(false);
            if (error) setError('No pudimos enviar el enlace. Revisá el correo e intentá nuevamente.');
            else setAviso('Si el correo tiene una cuenta habilitada, recibirás un enlace de acceso.');
          }}>Recuperar acceso / solicitar enlace nuevo</button>
          {aviso && <p role="status">{aviso}</p>}
        </div>
      </section>
    </main>
  );
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const inicio = location.pathname === '/';
  const presentacion = /^\/competencias(?:\/|$)/i.test(location.pathname);
  const rutaPublica = presentacion || (inicio && location.hash === '#competencias');
  const { session, errorSesion, perfil, errorPerfil, cargando, reintentarPerfil, requierePassword, terminarAcceso } =
    useAuth(!rutaPublica);
  const sessionTimeout = useSessionTimeout(session);

  const [miCuenta, setMiCuenta] = useState(false);
  const enlaceAtendido = useRef(false);
  const ultimaRutaCuenta = useRef<string | null>(null);
  const mostrarCuenta = !rutaPublica && Boolean(
    session && sessionTimeout.checked && !sessionTimeout.expired && !cargando &&
    (!inicio || !errorPerfil || requierePassword),
  );

  useEffect(() => {
    const enlaceFallido = enlaceVencido && !enlaceAtendido.current && !rutaPublica;
    const estabaEnCuenta = !rutaPublica && ultimaRutaCuenta.current === location.key;
    ultimaRutaCuenta.current = mostrarCuenta ? location.key : null;
    if (enlaceFallido || (inicio && estabaEnCuenta && sessionTimeout.expired && sessionTimeout.expirationReason)) {
      navigate('/login', { replace: true });
    }
    enlaceAtendido.current = true;
  }, [inicio, location.key, mostrarCuenta, navigate, rutaPublica, sessionTimeout.expired, sessionTimeout.expirationReason]);

  const mostrarInicio = inicio && !mostrarCuenta && !requierePassword;
  if (!rutaPublica && !mostrarInicio && !sessionTimeout.expired && (cargando || !sessionTimeout.checked)) {
    return (
      <main className="pantalla-carga" role="status">
        <Marca />
        <LoaderCircle size={24} className="girando" aria-hidden="true" />
        <p>Cargando tu cuenta…</p>
      </main>
    );
  }

  if (rutaPublica || mostrarInicio || !session || sessionTimeout.expired) {
    return (
      <Routes>
        <Route path="/" element={<InicioPublico />} />
        <Route path="/login" element={<Login key={sessionTimeout.expirationReason ?? 'login'} expirationReason={sessionTimeout.expirationReason} errorSesion={errorSesion} />} />
        <Route path="/competencias/:slug" element={<PresentacionCompetencia />} />
        <Route path="*" element={<PaginaPublicaNoEncontrada />} />
      </Routes>
    );
  }

  return (
    <div className="aplicacion">
      {sessionTimeout.warning && <SessionWarning reason={sessionTimeout.warning.reason} remainingSeconds={sessionTimeout.warning.remainingSeconds} onContinue={sessionTimeout.continueSession} onEnd={sessionTimeout.endSession} />}
      <header className="cabecera">
        <Marca />
        <span className="cabecera-leyenda">Gestión de competencias</span>
        <AccionesCuenta
          onCuenta={perfil && !requierePassword ? () => setMiCuenta(actual => !actual) : undefined}
          onSalir={() => { setMiCuenta(false); sessionTimeout.signOut(); }}
        />
      </header>

      <main className="contenido" id="contenido-principal">
        {errorPerfil ? (
          <section className="panel">
            <h1>No pudimos cargar tu cuenta</h1>
            <p className="texto-secundario" role="alert">
              {errorPerfil}
            </p>

            <button
              className="boton boton-principal"
              onClick={reintentarPerfil}
            >
              Reintentar
            </button>
          </section>
        ) : perfil ? (
          requierePassword ? <CompletarAcceso nombreUsuario={perfil.nombre_usuario} onListo={() => { terminarAcceso(); reintentarPerfil(); }} /> : miCuenta ? <MiCuenta nombreUsuario={perfil.nombre_usuario} correo={session.user.email ?? ''} onCancelar={() => setMiCuenta(false)} onGuardar={() => { setMiCuenta(false); reintentarPerfil(); }} /> : <Plataforma key={perfil.id} usuarioId={perfil.id} nombre={perfil.nombre} />
        ) : null}
      </main>
    </div>
  );
}
