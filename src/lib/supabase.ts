import { createClient } from '@supabase/supabase-js';

const parametrosAcceso = new URLSearchParams(window.location.hash.slice(1));
export const enlaceAcceso = ['invite', 'recovery'].includes(parametrosAcceso.get('type') ?? '');
export const enlaceVencido = parametrosAcceso.has('error') || new URLSearchParams(window.location.search).has('error');
export const LIMITE_CARGA_CUENTA_MS = 10000;

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabasePublishableKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error(
    'Falta configurar VITE_SUPABASE_URL o ' +
      'VITE_SUPABASE_PUBLISHABLE_KEY en .env.local.',
  );
}

const rutaAuth = `${new URL(supabaseUrl).pathname.replace(/\/$/, '')}/auth/v1/`;

const fetchConLimiteAuth: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : input;
  if (!new URL(url, window.location.href).pathname.startsWith(rutaAuth)) {
    return fetch(input, init);
  }

  const limite = AbortSignal.timeout(LIMITE_CARGA_CUENTA_MS);
  const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
  return fetch(input, { ...init, signal: signal ? AbortSignal.any([signal, limite]) : limite });
};

export const supabase = createClient(
  supabaseUrl,
  supabasePublishableKey,
  {
    global: { fetch: fetchConLimiteAuth },
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  },
);
