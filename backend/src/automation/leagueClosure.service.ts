import { PLAYING_DRAW_STATES } from '../shared/domain-enums.js';
import { changeMoney, reconcileOwnership, cancelPlayerOffers, verifyReservations } from '../shared/services/gameEconomy.service.js';
import { ownedIds, receivePlayer, removePlayer } from '../shared/domain/game-rules.js';
import { EntityManager, LockMode } from '@mikro-orm/core';
import { League } from '../Entities/League/league.entity.js';
import { Matchday } from '../Entities/Matchday/matchday.entity.js';
import { GameMatch } from '../Entities/GameMatch/gameMatch.entity.js';
import { Tournament } from '../Entities/Tournament/tournament.entity.js';
import { Participant } from '../Entities/Participant/participant.entity.js';
import { ParticipantSquad } from '../Entities/ParticipantSquad/participantSquad.entity.js';
import { MatchdayMarket } from '../Entities/MatchdayMarket/matchdayMarket.entity.js';
import { Bid } from '../Entities/Bid/bid.entity.js';
import { DependantPlayer } from '../Entities/DependantPlayer/dependantPlayer.entity.js';
import { RealPlayer } from '../Entities/RealPlayer/realPlayer.entity.js';
import { ParticipantMatchdayPoints } from '../Entities/ParticipantMatchdayPoints/participantMatchdayPoints.entity.js';
import { Transaction } from '../Entities/Transaction/transaction.entity.js';
import { getTeamIdsByLeague } from '../Entities/RealTeamLeagueParticipation/realTeamLeagueParticipation.service.js';
import { recalculateMatchdayPoints } from '../Entities/Tournament/services/matchdayPoints.service.js';
import { compareBids, dateRewards } from './closure-policy.js';
import { selectMarketPlayers } from '../shared/services/marketPlayers.service.js';
import { settlePendingTransfers } from '../shared/services/gameCommands.service.js';

const idOf = (value: any): number => Number(value?.id ?? value);
const squadIds = (squad: ParticipantSquad) => [...squad.startingRealPlayersIds, ...squad.substitutesRealPlayersIds];

/** Caller fetched all ratings first. Every economic effect and the completion marker commit together. */
export async function commitLeagueClosure(em: EntityManager, matchdayId: number) {
  return em.transactional(async tx => {
    const date = await tx.findOneOrFail(Matchday, { id: matchdayId }, { populate: ['league'] });
    const league = await tx.findOneOrFail(League, { id: idOf(date.league) }, { lockMode: LockMode.PESSIMISTIC_WRITE });
    await tx.refresh(date, { lockMode: LockMode.PESSIMISTIC_WRITE });
    if (date.closureCompletedAt) return { alreadyCompleted: true, ...date.closureSummary };

    const tournaments = await tx.find(Tournament, { league, initialDrawState: { $in: [...PLAYING_DRAW_STATES] } }, { orderBy: { id: 'asc' } });
    const participants = await tx.find(Participant, { tournament: { league, initialDrawState: { $in: [...PLAYING_DRAW_STATES] } }, retiredAt: null }, {
      populate: ['tournament'], orderBy: { id: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE,
    });
    const squads = await tx.find(ParticipantSquad, { participant: { tournament: { league, initialDrawState: { $in: [...PLAYING_DRAW_STATES] } } }, releaseDate: null }, {
      orderBy: [{ acquisitionDate: 'desc' }, { id: 'desc' }],
    });
    const latestSquad = new Map<number, ParticipantSquad>();
    for (const squad of squads) if (!latestSquad.has(idOf(squad.participant))) latestSquad.set(idOf(squad.participant), squad);
    const summary = { tournaments: tournaments.length, processedBids: 0, awardedPlayers: 0,
      createdMarketPlayers: 0, rewardedParticipants: 0, distributedReward: 0, nextMatchdayId: null as number | null };
    const now = new Date();

    for (const tournament of tournaments) await reconcileOwnership(tx, tournament, 'baseline');
    for (const tournament of tournaments) {
      if (tournament.transferMode === 'deferred' && await settlePendingTransfers(tx, tournament, date)) {
        await tx.flush();
        await reconcileOwnership(tx, tournament, `deferred:${date.id}`);
        await tx.flush();
      }
    }

    // 2. Settle only open markets for this round (older leftover markets are also drained).
    const markets = await tx.find(MatchdayMarket, { closedAt: null, tournament: { league, initialDrawState: { $in: [...PLAYING_DRAW_STATES] } }, matchday: {
      league, season: date.season, matchdayNumber: { $lte: date.matchdayNumber },
    } }, { populate: ['tournament', 'sellerParticipant'] });
    const bids = markets.length ? await tx.find(Bid, { matchdayMarket: { $in: markets.map(m => m.id!) }, status: 'active' }, {
      populate: ['participant', 'realPlayer', 'matchdayMarket'], lockMode: LockMode.PESSIMISTIC_WRITE,
    }) : [];
    for (const bid of bids) {
      const market = markets.find(m => m.id === idOf(bid.matchdayMarket));
      if (!market || idOf(bid.tournament) !== idOf(market.tournament) || idOf(bid.participant.tournament) !== idOf(market.tournament)) throw new Error(`Bid ${bid.id} has inconsistent tournament/participant/market`);
    }
    const processed = new Set<number>();
    for (const market of markets) {
      const dependants = market.dependantPlayerIds.length ? await tx.find(DependantPlayer, {
        id: { $in: market.dependantPlayerIds }, tournament: market.tournament,
      }, { populate: ['realPlayer'] }) : [];
      for (const dependant of dependants) {
        const playerId = idOf(dependant.realPlayer);
        const offers = bids.filter(b => idOf(b.matchdayMarket) === market.id && idOf(b.realPlayer) === playerId && !processed.has(b.id!)).sort(compareBids);
        const owner = participants.find(p => idOf(p.tournament) === idOf(market.tournament) && latestSquad.has(p.id!) && squadIds(latestSquad.get(p.id!)!).includes(playerId));
        const winner = offers.find(b => {
          const squad = latestSquad.get(idOf(b.participant));
          return Number(b.offeredAmount) > 0 && !!squad && ownedIds(squad).length < 16 && squad.substitutesRealPlayersIds.length < 5
            && (!owner || (idOf(market.sellerParticipant) === owner.id && owner.id !== idOf(b.participant)))
            && Number(b.participant.bankBudget) >= Number(b.offeredAmount);
        });
        for (const bid of offers) {
          const p = bid.participant;
          const amount = Number(bid.offeredAmount);
          if (!Number.isFinite(amount) || amount < 0 || Number(p.reservedMoney) < amount) throw new Error(`Invalid bid reserve ${bid.id}`);
          if (bid === winner) {
            await changeMoney(tx, p, -amount, -amount, 'bid_purchase', `bid:${bid.id}:purchase`, 'bid', String(bid.id));
            const squad = latestSquad.get(p.id!)!;
            receivePlayer(squad, playerId);
            if (owner) {
              const sellerSquad = latestSquad.get(owner.id!)!;
              removePlayer(sellerSquad, playerId);
              await changeMoney(tx, owner, amount, 0, 'bid_purchase', `bid:${bid.id}:seller`, 'bid', String(bid.id));
            }
            bid.status = 'won';
            summary.awardedPlayers++;
          } else {
            await changeMoney(tx, p, 0, -amount, 'release', `bid:${bid.id}:lost`, 'bid', String(bid.id));
            bid.status = 'lost'; bid.cancellationDate = now;
          }
          summary.processedBids++; processed.add(bid.id!);
        }
      }
    }
    // Unmatched stale offers must never leave money reserved forever.
    for (const bid of bids) if (!processed.has(bid.id!)) {
      const amount = Number(bid.offeredAmount);
      if (!Number.isFinite(amount) || amount < 0 || Number(bid.participant.reservedMoney) < amount) throw new Error(`Invalid bid reserve ${bid.id}`);
      await changeMoney(tx, bid.participant, 0, -amount, 'release', `bid:${bid.id}:stale`, 'bid', String(bid.id));
      bid.status = 'lost'; bid.cancellationDate = now; summary.processedBids++;
    }
    for (const bid of bids) if (bid.status === 'won') await cancelPlayerOffers(tx, idOf(bid.tournament), idOf(bid.realPlayer));
    await tx.flush();

    // 3. Score the historical lineups, never the squads changed by the purchases above.
    await recalculateMatchdayPoints(tx, league, date);

    // Archive rather than delete: won/lost bids and their ledger references remain auditable.
    for (const market of markets) market.closedAt = now;
    for (const tournament of tournaments) await reconcileOwnership(tx, tournament, `closure:${date.id}`);
    await tx.flush();

    // 4. Next actual fixture round; do not invent matchdays if the season has finished.
    const laterClosed = await tx.findOne(Matchday, { league, season: date.season, matchdayNumber: { $gt: date.matchdayNumber }, closureCompletedAt: { $ne: null } });
    let next = laterClosed ? null : await tx.findOne(Matchday, { league, season: date.season,
      matchdayNumber: { $gt: date.matchdayNumber }, closureCompletedAt: null, status: { $ne: 'cancelled' },
    }, { orderBy: { matchdayNumber: 'asc' } });
    if (!next && !laterClosed && (league.competitionFormat === 'mixed' || league.hasGroups) && !date.season.endsWith('-knockout')) {
      const firstKnockout = await tx.findOne(Matchday, { league, season: `${date.season}-knockout`, status: { $ne: 'cancelled' } },
        { orderBy: { matchdayNumber: 'asc' } });
      if (firstKnockout && !firstKnockout.closureCompletedAt) next = firstKnockout;
    }
    summary.nextMatchdayId = next?.id ?? null;
    if (next) {
      const teamIds = await getTeamIdsByLeague(tx as any, league.id!);
      for (const tournament of tournaments) {
        const members = participants.filter(p => idOf(p.tournament) === tournament.id);
        const occupied = new Set(members.flatMap(p => latestSquad.has(p.id!) ? squadIds(latestSquad.get(p.id!)!) : []));
        const otherMarkets = await tx.find(MatchdayMarket, { tournament, closedAt: null }, { populate: [] });
        const otherIds = otherMarkets.flatMap(m => m.dependantPlayerIds);
        if (otherIds.length) for (const d of await tx.find(DependantPlayer, { id: { $in: otherIds } })) occupied.add(idOf(d.realPlayer));
        const alreadyPublished = new Set(otherMarkets
          .filter(m => idOf(m.matchday) === next.id && !m.sellerParticipant && m.origin !== 'participant_sale')
          .flatMap(m => m.dependantPlayerIds));
        const count = Math.max(0, members.length * 3 - alreadyPublished.size);
        const candidates = count && teamIds.length ? await tx.find(RealPlayer, { active: true,
          realTeam: { $in: teamIds }, ...(occupied.size ? { id: { $nin: [...occupied] } } : {}),
        }) : [];
        if (candidates.length < count) throw new Error(`Not enough free players for tournament ${tournament.id}: need ${count}, found ${candidates.length}`);
        const selected = await selectMarketPlayers(tx, tournament, candidates, count);
        await tx.flush();
        if (selected.length) tx.create(MatchdayMarket, { tournament, matchday: next, dependantPlayerIds: selected.map(d => d.id!),
          minimumPrice: 100, origin: 'system_matchday_refresh', creationDate: now, createdAt: now, updatedAt: now });
        summary.createdMarketPlayers += selected.length;
      }
    }
    await tx.flush();

    // 5. Award once from this date's standings. Postponed corrections do not repay prizes.
    const points = await tx.find(ParticipantMatchdayPoints, { matchday: date });
    const byParticipant = new Map(points.map(p => [idOf(p.participant), Number(p.matchdayPoints)]));
    const finishedMatches = tournaments.some(t => t.allowSquadChangesDuringMatchday)
      ? await tx.find(GameMatch, { matchday: date, status: 'finalizado' }) : [];
    const lastFinishedKickoff = Math.max(0, ...finishedMatches.map(match => match.startDateTime.getTime()));
    for (const tournament of tournaments) {
      const cutoff = Math.max(date.startDate?.getTime() ?? 0, tournament.allowSquadChangesDuringMatchday ? lastFinishedKickoff : 0);
      const members = participants.filter(p => idOf(p.tournament) === tournament.id && Math.max(
        p.joinDate?.getTime() ?? -Infinity, p.playingSince?.getTime() ?? -Infinity,
        tournament.initialDrawCompletedAt?.getTime() ?? -Infinity,
      ) < cutoff);
      const byId = new Map(members.map(p => [p.id!, p]));
      for (const reward of dateRewards(members.map(p => ({ id: p.id!, points: byParticipant.get(p.id!) ?? 0 })))) {
        const participant = byId.get(reward.id)!;
        await changeMoney(tx, participant, reward.amount, 0, 'matchday_reward', `reward:${tournament.id}:${date.id}:${participant.id}`, 'matchday', String(date.id));
        summary.rewardedParticipants++; summary.distributedReward += reward.amount;
      }
    }
    for (const tournament of tournaments) await verifyReservations(tx, tournament);
    date.closureCompletedAt = now; date.status = 'completed'; date.autoUpdateAt = null;
    date.closureSummary = summary;
    await tx.flush();
    return { alreadyCompleted: false, ...summary };
  });
}

/**
 * After a postponed match is recovered on an already closed date: participants who climbed in that date's
 * ranking receive the difference between the prize they are now due and what they already received.
 * Nobody is charged back. Only participants rewarded at the closure take part (same eligible group),
 * and retired participants do not receive new money.
 */
export async function adjustMatchdayRewards(tx: EntityManager, league: League, date: Matchday, recoveryKey: string) {
  const summary = { bonuses: 0, amount: 0 };
  if (!date.closureCompletedAt) return summary; // the regular closure has not paid yet; it will use complete points
  const tournaments = await tx.find(Tournament, { league, initialDrawState: { $in: [...PLAYING_DRAW_STATES] } }, { orderBy: { id: 'asc' } });
  const points = await tx.find(ParticipantMatchdayPoints, { matchday: date });
  const pointsByParticipant = new Map(points.map(p => [idOf(p.participant), Number(p.matchdayPoints)]));
  for (const tournament of tournaments) {
    const paidRows = await tx.find(Transaction, { tournament, type: 'matchday_reward', referenceTable: 'matchday', referenceId: String(date.id) });
    const basePrefix = `reward:${tournament.id}:${date.id}:`;
    const eligibleIds = new Set(paidRows.filter(row => String(row.eventKey ?? '').startsWith(basePrefix)).map(row => idOf(row.destinationParticipant)));
    if (!eligibleIds.size) continue;
    const paid = new Map<number, number>();
    for (const row of paidRows) {
      const id = idOf(row.destinationParticipant);
      paid.set(id, (paid.get(id) ?? 0) + Number(row.amount));
    }
    const members = await tx.find(Participant, { id: { $in: [...eligibleIds] }, tournament }, { orderBy: { id: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE });
    const byId = new Map(members.map(p => [p.id!, p]));
    for (const reward of dateRewards(members.map(p => ({ id: p.id!, points: pointsByParticipant.get(p.id!) ?? 0 })))) {
      const participant = byId.get(reward.id)!;
      const difference = reward.amount - (paid.get(reward.id) ?? 0);
      if (difference <= 0 || participant.retiredAt) continue;
      await changeMoney(tx, participant, difference, 0, 'matchday_reward',
        `reward-adjust:${tournament.id}:${date.id}:${participant.id}:${recoveryKey}`, 'matchday', String(date.id));
      summary.bonuses++; summary.amount += difference;
    }
  }
  await tx.flush();
  return summary;
}
