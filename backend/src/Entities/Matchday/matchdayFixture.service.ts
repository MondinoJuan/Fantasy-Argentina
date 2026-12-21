import type { EntityManager } from '@mikro-orm/core';
import { Matchday } from './matchday.entity.js';
import { GameMatch } from '../GameMatch/gameMatch.entity.js';

export interface LocalFixtureFilters {
  leagueId?: number | null;
  competitionId?: number | null;
}

/** Fixture already persisted in MySQL. Reads only the local copy: never calls the provider. */
export async function buildLocalFixture(em: EntityManager, filters: LocalFixtureFilters) {
  const { leagueId, competitionId } = filters;
  const leagueWhere = leagueId ? { id: leagueId } : competitionId ? { idEnApi: competitionId } : null;
  const matchdayWhere = leagueWhere ? { league: leagueWhere } : {};

  const matchdays = await em.find(Matchday, matchdayWhere as any, {
    populate: ['league'],
    orderBy: [{ startDate: 'asc' }, { matchdayNumber: 'asc' }],
  });
  const matches = matchdays.length
    ? await em.find(GameMatch, { matchday: { $in: matchdays.map(date => date.id!) } }, { orderBy: { startDateTime: 'asc' } })
    : [];

  const matchesByMatchday = new Map<number, GameMatch[]>();
  for (const match of matches) {
    const matchdayId = Number((match.matchday as any)?.id ?? match.matchday);
    const list = matchesByMatchday.get(matchdayId) ?? [];
    list.push(match);
    matchesByMatchday.set(matchdayId, list);
  }

  const groups = matchdays.map(matchday => ({
    matchdayId: matchday.id,
    matchdayNumber: matchday.matchdayNumber,
    season: matchday.season,
    startDate: matchday.startDate,
    endDate: matchday.endDate,
    status: matchday.status,
    league: {
      id: matchday.league?.id,
      idEnApi: matchday.league?.idEnApi,
      name: matchday.league?.name,
    },
    matches: (matchesByMatchday.get(matchday.id!) ?? []).map(match => ({
      id: match.id,
      externalApiId: match.externalApiId,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      startDateTime: match.startDateTime,
      status: match.status,
      homeScore: match.homeScore ?? null,
      awayScore: match.awayScore ?? null,
    })),
  }));

  return {
    leagueId: leagueId ?? null,
    competitionId: competitionId ?? null,
    totalMatchdays: groups.length,
    totalMatches: matches.length,
    matchdays: groups,
  };
}
