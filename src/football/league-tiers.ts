/**
 * League tiers used by the football ranking. This is an EDITABLE preference list (not a statistic):
 * it encodes which competitions the operator considers most relevant.
 *
 * Keys are "Category / League" exactly as Playdoit's sport menu names them (culture es-ES), because
 * league names alone are ambiguous ("Premier League" exists in England, Saudi Arabia, Northern
 * Ireland…). Matching is accent/case-insensitive and exact.
 */
export const LEAGUE_TIERS: Record<1 | 2 | 3, string[]> = {
  1: [
    'Europa / UEFA Champions League', 'Europa / Liga de Naciones UEFA', 'Europa / Europa League',
    'Inglaterra / Premier League', 'España / LaLiga', 'Italia / Serie A', 'Alemania / Bundesliga', 'Francia / Ligue 1',
    'México / Liga MX', 'Américas / Copa Libertadores', 'Mundo / Copa Mundial', 'Mundo / Mundial de Clubes', 'Mundo / FIFA Intercontinental Cup',
  ],
  2: [
    'Europa / Conference League', 'Estados Unidos / MLS', 'Países Bajos / Eredivisie', 'Portugal / Primeira Liga', 'Inglaterra / Championship',
    'España / Copa del Rey', 'Inglaterra / FA Cup', 'Inglaterra / EFL Cup', 'Italia / Copa Italia', 'Alemania / Copa de Alemania', 'Francia / Coupe de France',
    'Brasil / Brasileiro Serie A', 'Argentina / Liga Profesional', 'Américas / Copa Sudamericana', 'Bélgica / Pro League', 'Turquía / Super Lig',
    'Escocia / Premiership', 'Mundo / Partidos Amistosos Internacionales', 'Mundo / Liga de Naciones CONCACAF', 'México / Liga de Expansión MX',
  ],
  3: [
    'España / LaLiga 2', 'Italia / Serie B', 'Alemania / 2. Bundesliga', 'Francia / Ligue 2', 'Inglaterra / League One', 'México / Liga MX Femenil',
    'Colombia / Primera A', 'Chile / Liga de Primera', 'Ecuador / LigaPro', 'Grecia / Super League', 'Dinamarca / Superligaen', 'Arabia Saudita / Saudi Pro League',
    'Brasil / Copa de Brasil', 'Argentina / Copa Argentina', 'Australia / A-League', 'Europa / Liga Campeones UEFA Femenino',
  ],
};

export const TIER_POINTS: Record<1 | 2 | 3, number> = { 1: 30, 2: 18, 3: 8 };
