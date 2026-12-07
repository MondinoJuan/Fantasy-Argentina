import type { EntityManager } from '@mikro-orm/core';
import { Tournament } from '../../Entities/Tournament/tournament.entity.js';
import { DependantPlayer } from '../../Entities/DependantPlayer/dependantPlayer.entity.js';
import { RealPlayer } from '../../Entities/RealPlayer/realPlayer.entity.js';
import { getTeamIdsByLeague } from '../../Entities/RealTeamLeagueParticipation/realTeamLeagueParticipation.service.js';
import { entityId } from '../domain/game-rules.js';

/**
 * Sports catalogs scoped to one tournament (optional `?tournamentId=` on the catalog endpoints).
 * The game-access middleware already verified that the user can see that tournament.
 * Without the parameter the endpoints keep returning the full local catalog (superadmin screens).
 */
export function catalogTournamentId(query: Record<string, unknown>): number | null {
  const raw = query.tournamentId;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function tournamentLeagueId(em: EntityManager, tournamentId: number): Promise<number> {
  const tournament = await em.findOneOrFail(Tournament, { id: tournamentId });
  return entityId(tournament.league);
}

/** League players plus every player the tournament ever referenced (squads, markets), even if he left the league. */
export async function tournamentRealPlayerIds(em: EntityManager, tournamentId: number): Promise<{ leagueId: number; teamIds: number[]; playerIds: number[] }> {
  const leagueId = await tournamentLeagueId(em, tournamentId);
  const teamIds = await getTeamIdsByLeague(em as any, leagueId);
  const dependants = await em.find(DependantPlayer, { tournament: tournamentId });
  const leaguePlayers = teamIds.length ? await em.find(RealPlayer, { realTeam: { $in: teamIds } }, { fields: ['id'] as any }) : [];
  const playerIds = [...new Set([...leaguePlayers.map(p => p.id!), ...dependants.map(d => entityId(d.realPlayer))])];
  return { leagueId, teamIds, playerIds };
}
