import { LockMode, type EntityManager } from '@mikro-orm/core';
import { PLAYING_DRAW_STATES } from '../domain-enums.js';
import { GameRuleError, entityId } from '../domain/game-rules.js';
import { orm } from '../db/orm.js';
import { League } from '../../Entities/League/league.entity.js';
import { Tournament } from '../../Entities/Tournament/tournament.entity.js';
import { Participant } from '../../Entities/Participant/participant.entity.js';
import { Matchday } from '../../Entities/Matchday/matchday.entity.js';
import { MatchdayMarket } from '../../Entities/MatchdayMarket/matchdayMarket.entity.js';
import { RealPlayer } from '../../Entities/RealPlayer/realPlayer.entity.js';
import { getTeamIdsByLeague } from '../../Entities/RealTeamLeagueParticipation/realTeamLeagueParticipation.service.js';
import { getCurrentMatchday, getTournamentReservedRealPlayerIds } from '../../Entities/Tournament/tournament-participation.service.js';
import { findMatchdayBidDeadlines } from './matchdayBidDeadline.service.js';
import { selectMarketPlayers } from './marketPlayers.service.js';

export const MARKET_PLAYERS_PER_PARTICIPANT = 3;

export type MarketReplenishmentResult =
  | { status: 'created'; matchdayId: number; created: number }
  | { status: 'complete'; matchdayId: number }
  | { status: 'skipped'; reason: 'not_started' | 'no_participants' | 'no_open_matchday' | 'other_matchday_market_open' };

/**
 * Publishes the system market missing for the date whose bids are open: 3 players per active participant.
 * Idempotent: counts what is already published for that date and only adds the difference.
 * The caller must hold the tournament lock (start/draft transaction) or use ensureLeagueMarkets.
 */
export async function replenishTournamentMarket(tx: EntityManager, tournament: Tournament): Promise<MarketReplenishmentResult> {
  if (!(PLAYING_DRAW_STATES as readonly string[]).includes(tournament.initialDrawState as string)) return { status: 'skipped', reason: 'not_started' };
  const members = (await tx.find(Participant, { tournament, retiredAt: null })).length;
  if (!members) return { status: 'skipped', reason: 'no_participants' };

  const matchday = await getCurrentMatchday(tournament, tx);
  if (!matchday) return { status: 'skipped', reason: 'no_open_matchday' };

  const openSystemMarkets = (await tx.find(MatchdayMarket, { tournament, closedAt: null }))
    .filter(market => !market.sellerParticipant && market.origin !== 'participant_sale');
  const sameDate = openSystemMarkets.filter(market => entityId(market.matchday) === matchday.id);
  const otherDates = openSystemMarkets.filter(market => entityId(market.matchday) !== matchday.id);
  if (otherDates.length) {
    // A closure already published the market of another date that still accepts bids: never duplicate it.
    const otherMatchdays = await tx.find(Matchday, { id: { $in: otherDates.map(market => entityId(market.matchday)) } });
    const deadlines = await findMatchdayBidDeadlines(tx, otherMatchdays);
    const now = Date.now();
    if (otherMatchdays.some(date => !date.closureCompletedAt && (deadlines.get(date.id!)?.getTime() ?? 0) > now)) {
      return { status: 'skipped', reason: 'other_matchday_market_open' };
    }
  }

  const published = new Set(sameDate.flatMap(market => market.dependantPlayerIds));
  const missing = members * MARKET_PLAYERS_PER_PARTICIPANT - published.size;
  if (missing <= 0) return { status: 'complete', matchdayId: matchday.id! };

  const leagueId = entityId(tournament.league);
  const teamIds = await getTeamIdsByLeague(tx as any, leagueId);
  const reserved = await getTournamentReservedRealPlayerIds(tournament, tx);
  const candidates = teamIds.length ? await tx.find(RealPlayer, {
    active: true, realTeam: { $in: teamIds }, ...(reserved.size ? { id: { $nin: [...reserved] } } : {}),
  }) : [];
  if (candidates.length < missing) throw new GameRuleError('No hay suficientes jugadores libres para completar el mercado');

  const selected = await selectMarketPlayers(tx, tournament, candidates, missing);
  await tx.flush();
  const now = new Date();
  tx.create(MatchdayMarket, {
    tournament, matchday, dependantPlayerIds: selected.map(dependant => dependant.id!),
    minimumPrice: 100, origin: sameDate.length ? 'system_matchday_refresh' : 'system_initial_market',
    creationDate: now, createdAt: now, updatedAt: now,
  } as any);
  await tx.flush();
  return { status: 'created', matchdayId: matchday.id!, created: selected.length };
}

/**
 * Background repair for every playing tournament of a league: covers tournaments started in the off-season
 * (no open date at start) and dates loaded later. Lock order league -> tournament, the same as the closure.
 */
export async function ensureLeagueMarkets(leagueId: number) {
  const ids = (await orm.em.fork().find(Tournament, { league: leagueId, initialDrawState: { $in: [...PLAYING_DRAW_STATES] } }, { fields: ['id'] }))
    .map(tournament => tournament.id!);
  const results: Array<{ tournamentId: number } & (MarketReplenishmentResult | { status: 'error'; message: string })> = [];
  for (const tournamentId of ids) {
    try {
      const result = await orm.em.fork().transactional(async tx => {
        await tx.findOneOrFail(League, { id: leagueId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        const tournament = await tx.findOneOrFail(Tournament, { id: tournamentId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        return replenishTournamentMarket(tx, tournament);
      });
      results.push({ tournamentId, ...result });
      if (result.status === 'created') console.log(`[market] tournament ${tournamentId}: published ${result.created} players for matchday ${result.matchdayId}`);
    } catch (error: any) {
      const message = String(error?.message ?? error);
      results.push({ tournamentId, status: 'error', message });
      console.error(`[market] tournament ${tournamentId}:`, message);
    }
  }
  return results;
}
