import type { EntityManager } from '@mikro-orm/core';
import { matchdayBidDeadline } from '../../automation/closure-policy.js';
import { GameMatch } from '../../Entities/GameMatch/gameMatch.entity.js';
import type { Matchday } from '../../Entities/Matchday/matchday.entity.js';
import { entityId } from '../domain/game-rules.js';

export async function findMatchdayBidDeadlines(em: EntityManager, matchdays: Matchday[]) {
  const missing = matchdays.filter(date => !date.autoUpdateAt).map(date => date.id!);
  const matchesByDate = new Map<number, GameMatch[]>();
  if (missing.length) {
    for (const match of await em.find(GameMatch, { matchday: { $in: missing } })) {
      const matchdayId = entityId(match.matchday);
      const matches = matchesByDate.get(matchdayId) ?? [];
      matches.push(match);
      matchesByDate.set(matchdayId, matches);
    }
  }
  return new Map(matchdays.map(date => [date.id!, matchdayBidDeadline(date, matchesByDate.get(date.id!) ?? [])]));
}
