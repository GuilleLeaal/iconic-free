import { ArrowDown, ArrowRight, Camera } from 'lucide-react';
import { Link } from 'react-router';
import MarcoPublico from './MarcoPublico';
import { competenciasPublicas, rutaCompetencia } from './competenciasPublicas';
import './inicioPublico.css';

export default function InicioPublico() {
  return (
    <MarcoPublico>
      <section className="inicio-hero" aria-labelledby="inicio-titulo">
        <div className="inicio-hero-grafica" aria-hidden="true">
          <div className="inicio-hero-trazos"><span /></div>
        </div>
        <div className="inicio-hero-texto">
          <h1 id="inicio-titulo">
            Competencias de{" "}
            <span className="inicio-hero-linea">freestyle <span>en Uruguay.</span></span>
          </h1>
          <p className="inicio-descripcion">Conocé a las competencias de freestyle que usan esta plataforma.</p>
          <a className="inicio-explorar" href="#competencias">Ver competencias <ArrowDown size={17} aria-hidden="true" /></a>
        </div>
      </section>

      <section id="competencias" className="inicio-competencias" aria-labelledby="competencias-titulo">
        <div className="inicio-seccion-titulo">
          <h2 id="competencias-titulo">Competencias</h2>
        </div>
        <ul className="inicio-grilla">
          {competenciasPublicas.map(competencia => (
            <li key={competencia.cuenta}>
              <Link
                className={`inicio-competencia inicio-competencia--${competencia.identidad}`}
                to={rutaCompetencia(competencia)}
                aria-label={`Conocer ${competencia.nombre}`}
              >
                <div className="inicio-identidad">
                  <img src={competencia.logo} alt={`Logo de ${competencia.nombre}`} width={150} height={150} loading="lazy" decoding="async" />
                </div>
                <div className="inicio-competencia-pie">
                  <div>
                    <h3>{competencia.nombre}</h3>
                    <span className="inicio-competencia-cuenta"><Camera size={14} aria-hidden="true" />@{competencia.cuenta}</span>
                  </div>
                  <ArrowRight className="inicio-flecha" size={18} aria-hidden="true" />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="inicio-organizacion" aria-labelledby="organizacion-titulo">
        <div><h2 id="organizacion-titulo">Organización y jurados</h2><p>Ingresá para administrar fechas, inscripciones, sorteos y resultados.</p></div>
        <Link className="inicio-acceso" to="/login">Iniciar sesión <ArrowRight size={17} aria-hidden="true" /></Link>
      </section>
    </MarcoPublico>
  );
}
