export type SuperadminAction =
  | 'persistPlayers'
  | 'persistTeams'
  | 'persistSport'
  | 'persistLeague'
  | 'persistUltSeason'
  | 'persistFixture'
  | 'persistLeagueKnockoutStage'
  | 'getPersistedFixture'
  | 'getAllUsers'
  | 'getAllSports'
  | 'getAllLeagues'
  | 'getAllRealTeams'
  | 'getAllRealTeamLeagueParticipations'
  | 'getAllRealPlayers'
  | 'getAllTournaments'
  | 'getAllParticipants'
  | 'getAllParticipantSquads'
  | 'getAllMatchdays'
  | 'getAllMatches'
  | 'getAllMatchdayMarkets'
  | 'getAllBids'
  | 'getAllNegotiations'
  | 'getAllTransactions'
  | 'getAllPlayerPerformances'
  | 'getAllPlayerPointsBreakdowns'
  | 'getAllParticipantMatchdayPoints'
  | 'getLeaguesTournamentCounts'
  | 'getMatchdayAutomationSchedule'
  | 'rankingsByDate'
  | 'updateTeamSquad'
  | 'syncPlayedMatchResults'
  | 'sumEndOfMatchdayPoints'
  | 'settleMarketByLeague'
  | 'translateRealPlayerPrices';

export type ActionField =
  | 'sportId'
  | 'competitionId'
  | 'seasonId'
  | 'leagueId'
  | 'leagueIdEnApi'
  | 'idEnApi'
  | 'country'
  | 'kncokoutStage'
  | 'competitionFormat'
  | 'hasGroups'
  | 'hasTwoLegKnockout'
  | 'descripcion'
  | 'cupoTitular'
  | 'cupoSuplente'
  | 'teamIdEnApi'
  | 'matchdayNumber'
  | 'matchdayId'
  | 'matchdayRef'
  | 'gameMatchId'
  | 'season'
  | 'limiteMin'
  | 'limiteMax';

export const SUPERADMIN_FIELD_LABELS: Record<ActionField, string> = {
  sportId: 'Deporte',
  competitionId: 'Liga (competencia en SportsApiPro)',
  seasonId: 'Temporada (ultSeason)',
  leagueId: 'Liga',
  leagueIdEnApi: 'Liga',
  idEnApi: 'Liga a persistir',
  country: 'País (opcional)',
  kncokoutStage: 'Tiene knockout stage',
  competitionFormat: 'Formato de competencia',
  hasGroups: 'Tiene fase de grupos',
  hasTwoLegKnockout: 'Knockout ida y vuelta',
  descripcion: 'Descripción deporte',
  cupoTitular: 'Cupo titular',
  cupoSuplente: 'Cupo suplente',
  teamIdEnApi: 'Team ID en API',
  matchdayNumber: 'Nro fecha',
  matchdayId: 'Fecha',
  matchdayRef: 'Fecha (completa nro y temporada)',
  gameMatchId: 'Partido (opcional: vacío = toda la fecha)',
  season: 'Temporada local',
  limiteMin: 'Límite mínimo traducido',
  limiteMax: 'Límite máximo traducido',
};

export const SUPERADMIN_ACTION_CONFIG: Record<SuperadminAction, { title: string; fields: ActionField[] }> = {
  persistPlayers: { title: 'Persistir jugadores', fields: ['leagueIdEnApi'] },
  persistTeams: { title: 'Persistir equipos', fields: ['leagueIdEnApi'] },
  persistSport: { title: 'Persistir deporte', fields: ['sportId', 'descripcion', 'cupoTitular', 'cupoSuplente'] },
  persistLeague: { title: 'Persistir liga', fields: ['idEnApi', 'country', 'kncokoutStage', 'competitionFormat', 'hasGroups', 'hasTwoLegKnockout', 'limiteMin', 'limiteMax'] },
  persistUltSeason: { title: 'Persistir ultSeason', fields: ['leagueIdEnApi'] },
  persistFixture: { title: 'Persistir fixture', fields: ['competitionId', 'seasonId'] },
  persistLeagueKnockoutStage: { title: 'Cargar kncokoutStage de league', fields: ['leagueIdEnApi'] },
  getPersistedFixture: { title: 'Ver fixture persistido de una liga', fields: ['leagueId'] },

  getAllUsers: { title: 'Get all users', fields: [] },
  getAllSports: { title: 'Get all sports', fields: [] },
  getAllLeagues: { title: 'Get all leagues', fields: [] },
  getAllRealTeams: { title: 'Get all real teams', fields: [] },
  getAllRealTeamLeagueParticipations: { title: 'Get all real team league participations', fields: [] },
  getAllRealPlayers: { title: 'Get all real players', fields: [] },
  getAllTournaments: { title: 'Get all tournaments', fields: [] },
  getAllParticipants: { title: 'Get all participants', fields: [] },
  getAllParticipantSquads: { title: 'Get all participant squads', fields: [] },
  getAllMatchdays: { title: 'Get all matchdays', fields: [] },
  getAllMatches: { title: 'Get all matches', fields: [] },
  getAllMatchdayMarkets: { title: 'Get all matchday markets', fields: [] },
  getAllBids: { title: 'Get all bids', fields: [] },
  getAllNegotiations: { title: 'Get all negotiations', fields: [] },
  getAllTransactions: { title: 'Get all transactions', fields: [] },
  getAllPlayerPerformances: { title: 'Get all player performances', fields: [] },
  getAllPlayerPointsBreakdowns: { title: 'Get all player points breakdowns', fields: [] },
  getAllParticipantMatchdayPoints: { title: 'Get all participant matchday points', fields: [] },
  getLeaguesTournamentCounts: { title: 'Leagues persistidas + cantidad de tournaments', fields: [] },
  getMatchdayAutomationSchedule: { title: 'Ver fecha actualización puntos/market por fecha', fields: [] },

  rankingsByDate: { title: 'Recuperar notas de una fecha', fields: ['competitionId', 'matchdayId'] },
  updateTeamSquad: { title: 'Actualizar plantilla de equipos de una liga', fields: ['leagueId'] },
  syncPlayedMatchResults: { title: 'Actualizar resultados jugados', fields: ['competitionId'] },
  sumEndOfMatchdayPoints: { title: 'Suma puntos de fin de fecha', fields: ['leagueId', 'matchdayRef', 'matchdayNumber', 'season', 'gameMatchId'] },
  settleMarketByLeague: { title: 'Ejecutar cierre completo de fecha', fields: ['leagueId', 'matchdayRef', 'matchdayNumber', 'season'] },
  translateRealPlayerPrices: { title: 'Traducir precios de realPlayer', fields: ['leagueId'] },
};
