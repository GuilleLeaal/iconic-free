import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { BarChart3, ClipboardList, GitBranch, LoaderCircle, RefreshCw, Settings2, Shuffle, UsersRound } from "lucide-react";

import { supabase } from "../../lib/supabase";
import type { Fecha } from "./fechasService";

import InscripcionesPanel from "../inscripciones/InscripcionesPanel";
import ManualClasiPanel from '../clasificatorias/ManualClasiPanel';
import SorteoPanel from "../sorteos/SorteoPanel";
import ClasificatoriasPanel from "../clasificatorias/ClasificatoriasPanel";
import EliminatoriasPanel from "../eliminatorias/EliminatoriasPanel";
import ResultadosClasiPanel from "../clasificatorias/ResultadosClasiPanel";
import "./gestionFecha.css";
import ConfiguracionFecha from './ConfiguracionFecha';
import JuradosPanel from '../jurados/JuradosPanel';
import PlanillasPanel from '../planillas/PlanillasPanel';


const SECCIONES = [
  { id: "inscripciones", nombre: "Inscripciones", icono: UsersRound },
  { id: "sorteos", nombre: "Sorteos", icono: Shuffle },
  { id: "clasificatorias", nombre: "Clasificatorias", icono: ClipboardList },
  { id: "resultados", nombre: "Resultados", icono: BarChart3 },
  { id: "eliminatorias", nombre: "Eliminatorias", icono: GitBranch },
  { id: "configuracion", nombre: "Configuración", icono: Settings2 },
] as const;

type Seccion = (typeof SECCIONES)[number]["id"];

function esSeccion(valor: string | null): valor is Seccion {
  return SECCIONES.some((seccion) => seccion.id === valor);
}

export default function GestionFecha({ fecha, onFechaActualizada, onConfiguracionActualizada }: {
  fecha: Fecha;
  onFechaActualizada: (fecha: Fecha) => void;
  onConfiguracionActualizada: () => void;
}) {
  const [parametros, setParametros] = useSearchParams();
  const gestion = useRef<HTMLDivElement>(null);

  const vista = parametros.get("vista");
  const armadoManual = fecha.armado_clasis === 'manual';
  const seccion: Seccion = esSeccion(vista) && !(armadoManual && vista === 'sorteos') ? vista : "inscripciones";

  const [bloqueado, setBloqueado] = useState(true);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let cancelado = false;

    async function cargar() {
      setCargando(true);
      setBloqueado(true);
      setError("");

      try {
        const [resultadoFecha, resultadoSorteo] = await Promise.all([
          supabase
            .from("fechas")
            .select("*")
            .eq("id", fecha.id)
            .single<Fecha>(),

          supabase
            .from("sorteos")
            .select("id")
            .eq("fecha_id", fecha.id)
            .eq("vigente", true)
            .maybeSingle<{ id: string }>(),
        ]);

        if (resultadoFecha.error || resultadoSorteo.error) {
          throw new Error("No pudimos actualizar el estado de la fecha.");
        }

        if (!cancelado) {
          onFechaActualizada(resultadoFecha.data);
          setBloqueado(resultadoSorteo.data !== null);
        }
      } catch (errorCarga) {
        if (!cancelado) {
          setError(
            errorCarga instanceof Error
              ? errorCarga.message
              : "No pudimos cargar esta sección.",
          );
        }
      } finally {
        if (!cancelado) setCargando(false);
      }
    }

    void cargar();

    return () => {
      cancelado = true;
    };
  }, [fecha.id, seccion, intento, onFechaActualizada]);

  function cambiarSeccion(destino: Seccion) {
    if (destino === seccion) return;

    if (gestion.current && gestion.current.getBoundingClientRect().top < 0) {
      gestion.current.scrollIntoView({ block: 'start' });
    }

    setCargando(true);
    setBloqueado(true);

    setParametros((actuales) => {
      const nuevos = new URLSearchParams(actuales);
      nuevos.set("vista", destino);
      return nuevos;
    });
  }

  return (
    <div className="gestion-fecha" ref={gestion}>
      <nav className={armadoManual ? 'navegacion-fecha navegacion-fecha-manual' : 'navegacion-fecha'} aria-label="Organización de la fecha">
        {SECCIONES.filter(item => !armadoManual || item.id !== 'sorteos').map((item) => (
          <button
            type="button"
            key={item.id}
            className={seccion === item.id ? "seccion-fecha-activa" : ""}
            aria-current={seccion === item.id ? "page" : undefined}
            onClick={() => cambiarSeccion(item.id)}
          >
            <item.icono size={17} aria-hidden="true" />
            <span>{item.nombre}</span>
          </button>
        ))}
      </nav>

      {error ? (
        <div className="panel estado-gestion-fecha">
          <p className="mensaje-error" role="alert">
            {error}
          </p>

          <button
            type="button"
            className="boton boton-secundario"
            onClick={() => setIntento((actual) => actual + 1)}
          >
            <RefreshCw size={17} aria-hidden="true" />
            Reintentar
          </button>
        </div>
      ) : cargando ? (
        <div className="estado-gestion-fecha" role="status">
          <LoaderCircle size={20} className="girando" aria-hidden="true" />
          Cargando sección…
        </div>
      ) : (
        <>
          {seccion === "inscripciones" && (fecha.armado_clasis === 'manual' && ['borrador', 'inscripciones'].includes(fecha.estado) ?
            <ManualClasiPanel key={fecha.id} fecha={fecha} bloqueado={bloqueado}
              onContinue={() => cambiarSeccion('clasificatorias')} onEliminatorias={() => cambiarSeccion('eliminatorias')} /> :
            <InscripcionesPanel
              key={fecha.id}
              fecha={fecha}
              bloqueado={bloqueado}
            />
          )}

          {seccion === "sorteos" && (
            <SorteoPanel
              key={`${fecha.id}:${fecha.estado}`}
              fecha={fecha}
              onBloqueoChange={setBloqueado}
            />
          )}

          {seccion === "clasificatorias" && (
            <ClasificatoriasPanel
              key={fecha.id}
              fecha={fecha}
              onFechaActualizada={onFechaActualizada}
            />
          )}

          {seccion === "resultados" && (
            <ResultadosClasiPanel
              key={fecha.id}
              fecha={fecha}
              onIrEliminatorias={() => cambiarSeccion("eliminatorias")}
            />
          )}
          {seccion === "eliminatorias" && (
            <EliminatoriasPanel
              key={fecha.id}
              fecha={fecha}
              onFechaActualizada={onFechaActualizada}
            />
          )}
          {seccion === 'configuracion' && <div className="configuracion-completa">
            <ConfiguracionFecha fecha={fecha} onActualizar={onConfiguracionActualizada} />
            <details className="acordeon"><summary><span>Jurados de clasificatorias<small>Asignaciones por grupo</small></span></summary>
            <JuradosPanel fecha={fecha} />
            </details>
            <details className="acordeon"><summary><span>Casillas de puntuación<small>La planilla compartida de las clasificatorias</small></span></summary>
            <PlanillasPanel fecha={fecha} />
            </details>

          </div>}
        </>
      )}
    </div>
  );
}
