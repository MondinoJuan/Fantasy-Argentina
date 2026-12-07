import type { EntityManager } from '@mikro-orm/core';
import { DependantPlayer } from '../../Entities/DependantPlayer/dependantPlayer.entity.js';
import { MatchdayMarket } from '../../Entities/MatchdayMarket/matchdayMarket.entity.js';
import type { RealPlayer } from '../../Entities/RealPlayer/realPlayer.entity.js';
import { getRealPlayerLeagueTranslatedValuesMap } from '../../Entities/RealPlayerLeagueValue/realPlayerLeagueValue.service.js';
import type { Tournament } from '../../Entities/Tournament/tournament.entity.js';
import { entityId } from '../domain/game-rules.js';

export async function selectMarketPlayers(em: EntityManager, tournament: Tournament, candidates: RealPlayer[], quantity: number) {
  if (!quantity || !candidates.length) return [];
  const candidateIds = candidates.map(player => player.id!);
  const dependants = await em.find(DependantPlayer, { tournament, realPlayer: { $in: candidateIds } });
  const byPlayer = new Map(dependants.map(row => [entityId(row.realPlayer), row]));
  const recorded = new Map<number, number>();
  for (const market of await em.find(MatchdayMarket, { tournament })) {
    if (market.origin === 'participant_sale') continue;
    for (const id of new Set(market.dependantPlayerIds)) recorded.set(id, (recorded.get(id) ?? 0) + 1);
  }

  const prices = await getRealPlayerLeagueTranslatedValuesMap(em, entityId(tournament.league), candidateIds);
  const highest = Math.max(1, ...[...prices.values()].map(price => price ?? 0));
  const ranked = candidates.map(player => {
    const dependant = byPlayer.get(player.id!);
    const appearances = Math.max(dependant?.marketAppearances ?? 0, recorded.get(dependant?.id ?? 0) ?? 0);
    const priceFactor = Math.max(0, prices.get(player.id!) ?? 0) / highest;
    const weight = appearances === 0 ? 3 : (1 + priceFactor) / appearances;
    return { player, dependant, appearances, order: -Math.log(1 - Math.random()) / weight };
  }).sort((left, right) => left.order - right.order);

  return ranked.slice(0, quantity).map(({ player, dependant, appearances }) => {
    const row = dependant ?? em.create(DependantPlayer, { tournament, realPlayer: player, marketValue: 0, marketAppearances: 0,
      createdAt: new Date(), updatedAt: new Date() });
    row.marketAppearances = appearances + 1;
    return row;
  });
}
