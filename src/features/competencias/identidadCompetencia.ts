import dem from '../../assets/competencias/dem.jpg';
import novena from '../../assets/competencias/9na-avenida.jpg';
import green from '../../assets/competencias/green-and-white.jpg';
import antag from '../../assets/competencias/antag.jpg';
import iconic from '../../assets/competencias/iconic.jpg';
import exiliados from '../../assets/competencias/exiliados-park.jpg';

export const logosCompetencias = { dem, novena, green, antag, iconic, exiliados };
type MarcaCompetencia = keyof typeof logosCompetencias;

const paletas = {
  dem: { acento: '#f8c814', fondo: '#1c190f', nombres: ['dem', 'dembattles', 'demuruguay', 'dembattlesuruguay'] },
  novena: { acento: '#8ed2bd', fondo: '#10201f', nombres: ['9na', '9naavenida', '9naavenidabattles', 'novenaavenida', 'novenaavenidabattles'] },
  green: { acento: '#b8e858', fondo: '#291e17', nombres: ['greenwhite', 'greenandwhite', 'greenywhite', 'greenandwhitefree'] },
  antag: { acento: '#ff686c', fondo: '#24151b', nombres: ['antag', 'antagfreestyle', 'antagfree'] },
  iconic: { acento: '#edc05a', fondo: '#211a12', nombres: ['iconic', 'iconicfree', 'iconicfreestyle'] },
  exiliados: { acento: '#f8e8c8', fondo: '#2b2215', nombres: ['exiliados', 'exiliadospark'] },
} satisfies Record<MarcaCompetencia, { acento: string; fondo: string; nombres: string[] }>;

export function identidadDeCompetencia(nombre: string) {
  const clave = nombre.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  // El directorio expone nombre e ID, sin vínculo con la ficha pública.
  const marca = (Object.keys(paletas) as MarcaCompetencia[]).find(id => paletas[id].nombres.includes(clave));
  return marca ? { marca, logo: logosCompetencias[marca], ...paletas[marca] } : undefined;
}
