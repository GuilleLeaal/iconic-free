import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { sessionIdentity } from '../lib/sessionPolicy';
import { supabase, enlaceAcceso, LIMITE_CARGA_CUENTA_MS } from '../lib/supabase';

type Perfil = {
  id: string;
  nombre: string;
  nombre_usuario: string | null;
};

type ResultadoPerfil = {
  sesionId: string;
  perfil: Perfil | null;
  error: string | null;
};

export function useAuth(consultarPerfil: boolean) {
  const [requierePassword, setRequierePassword] = useState(enlaceAcceso);
  const [session, setSession] = useState<Session | null>(null);
  const [sesionCargada, setSesionCargada] = useState(false);
  const [errorSesion, setErrorSesion] = useState<string | null>(null);
  const [resultadoPerfil, setResultadoPerfil] =
    useState<ResultadoPerfil | null>(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    const limite = window.setTimeout(() => {
      setErrorSesion('No pudimos comprobar tu sesión. Revisá la conexión y volvé a ingresar.');
    }, LIMITE_CARGA_CUENTA_MS);

    const { data } = supabase.auth.onAuthStateChange(
      (evento, nuevaSesion) => {
        if (evento === 'PASSWORD_RECOVERY') setRequierePassword(true);
        if (evento === 'SIGNED_OUT') setRequierePassword(false);
        if (!nuevaSesion) setResultadoPerfil(null);
        setSession(nuevaSesion);
        setSesionCargada(true);
        if (nuevaSesion) setErrorSesion(null);
        window.clearTimeout(limite);
      },
    );

    return () => {
      window.clearTimeout(limite);
      data.subscription.unsubscribe();
    };
  }, []);

  const usuarioId = consultarPerfil ? session?.user.id : undefined;
  const sesionId = sessionIdentity(session);

  useEffect(() => {
    if (!usuarioId || !sesionId) return;

    const consulta = new AbortController();
    const informarError = () => setResultadoPerfil({
      sesionId,
      perfil: null,
      error: 'No pudimos cargar tu perfil. Revisá la conexión e intentá nuevamente.',
    });
    const limite = window.setTimeout(() => {
      consulta.abort();
      informarError();
    }, LIMITE_CARGA_CUENTA_MS);

    const cargarPerfil = async () => {
      try {
        const { data, error } = await supabase
          .from('perfiles')
          .select('id, nombre, nombre_usuario')
          .eq('id', usuarioId)
          .abortSignal(consulta.signal)
          .single();

        if (error || !data) throw error ?? new Error('Perfil inválido.');

        if (!consulta.signal.aborted) {
          setResultadoPerfil({
            sesionId,
            perfil: {
              id: data.id,
              nombre: data.nombre,
              nombre_usuario: data.nombre_usuario ?? null,
            },
            error: null,
          });
        }
      } catch {
        if (!consulta.signal.aborted) informarError();
      } finally {
        window.clearTimeout(limite);
      }
    };

    void cargarPerfil();

    return () => {
      window.clearTimeout(limite);
      consulta.abort();
    };
  }, [usuarioId, sesionId, intento]);

  const resultadoActual =
    resultadoPerfil?.sesionId === sesionId
      ? resultadoPerfil
      : null;

  function reintentarPerfil() {
    setResultadoPerfil(null);
    setIntento((actual) => actual + 1);
  }

  return {
    requierePassword,
    terminarAcceso: () => setRequierePassword(false),
    session,
    errorSesion,
    perfil: resultadoActual?.perfil ?? null,
    errorPerfil: resultadoActual?.error ?? null,
    cargando:
      (!sesionCargada && !errorSesion) ||
      Boolean(
        usuarioId &&
          !resultadoActual?.perfil &&
          !resultadoActual?.error,
      ),
    reintentarPerfil,
  };
}
