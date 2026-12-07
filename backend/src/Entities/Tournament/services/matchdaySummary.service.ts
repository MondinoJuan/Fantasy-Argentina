import type { EntityManager } from '@mikro-orm/core';
import { Bid } from '../../Bid/bid.entity.js';
import { Matchday } from '../../Matchday/matchday.entity.js';
import { OwnershipMovement } from '../../OwnershipMovement/ownershipMovement.entity.js';
import { ParticipantMatchdayPoints } from '../../ParticipantMatchdayPoints/participantMatchdayPoints.entity.js';
import type { Tournament } from '../tournament.entity.js';
import { entityId, GameRuleError } from '../../../shared/domain/game-rules.js';
import { dateRewards } from '../../../automation/closure-policy.js';

export async function matchdaySummary(em: EntityManager, tournament: Tournament, id: number) {
  const date = await em.findOneOrFail(Matchday, { id, league: tournament.league });
  if (!date.closureCompletedAt) throw new GameRuleError('El resumen se publica cuando cierra la fecha.');
  const results = await em.find(ParticipantMatchdayPoints, { participant: { tournament }, matchday: { startDate: { $lte: date.startDate }, closureCompletedAt: { $ne: null } } },
    { populate: ['participant.user', 'matchday'] });
  const current = results.filter(row => entityId(row.matchday) === id);
  if (!current.length) throw new GameRuleError('Esta fecha no tiene resultados para el torneo.', 404);

  const previous = new Map<number, number>();
  const accumulated = new Map<number, number>();
  for (const row of results) {
    const participant = entityId(row.participant);
    if (entityId(row.matchday) !== id && row.matchday.startDate >= date.startDate) continue;
    accumulated.set(participant, (accumulated.get(participant) ?? 0) + row.matchdayPoints);
    if (entityId(row.matchday) !== id) previous.set(participant, (previous.get(participant) ?? 0) + row.matchdayPoints);
  }
  const ranks = (totals: Map<number, number>) => new Map(dateRewards([...totals].map(([id, points]) => ({ id, points: Math.round(points * 1000) / 1000 })))
    .map(row => [row.id, row.rank]));
  const before = ranks(previous), after = ranks(accumulated);
  const byParticipant = new Map(current.map(row => [entityId(row.participant), row]));
  const ranking = dateRewards(current.map(row => ({ id: entityId(row.participant), points: row.matchdayPoints }))).map(row => {
    const result = byParticipant.get(row.id)!;
    const oldRank = before.get(row.id), newRank = after.get(row.id)!;
    return { name: result.participant.user.username, rank: row.rank, points: result.matchdayPoints,
      movement: oldRank === undefined ? null : oldRank - newRank };
  });

  const bids = await em.find(Bid, { tournament, status: 'won', matchdayMarket: { matchday: id, closedAt: { $ne: null } } },
    { populate: ['participant.user', 'realPlayer'], orderBy: { id: 'asc' } });
  const transfers = await em.find(OwnershipMovement, { ownership: { tournament }, previousOwner: { $ne: null }, nextOwner: { $ne: null },
    $or: [{ reason: { $in: ['negotiation', 'clause_purchase'] }, occurredAt: { $gte: date.startDate, $lte: date.closureCompletedAt } }, { reason: `deferred:${id}` }],
  }, { populate: ['ownership.realPlayer', 'previousOwner.user', 'nextOwner.user'], orderBy: { occurredAt: 'asc' } });
  return { tournamentName: tournament.name, round: date.matchdayNumber, season: date.season, ranking,
    winners: bids.map(bid => ({ player: bid.realPlayer.name, winner: bid.participant.user.username })),
    transfers: transfers.map(row => ({ player: row.ownership.realPlayer.name, from: row.previousOwner!.user.username, to: row.nextOwner!.user.username })),
  };
}
