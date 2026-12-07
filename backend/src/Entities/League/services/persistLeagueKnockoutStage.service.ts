import { LockMode } from '@mikro-orm/core';
import { closureTime, sportsMatchStatus } from '../../../automation/closure-policy.js';
import { orm } from '../../../shared/db/orm.js';
import { requestSportsApiPro } from '../../../integrations/sportsapipro/sportsapipro.client.js';
import { League } from '../league.entity.js';
import { UltSeason } from '../../UltSeason/ultSeason.entity.js';
import { Matchday } from '../../Matchday/matchday.entity.js';
import { GameMatch } from '../../GameMatch/gameMatch.entity.js';

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function kickoff(raw: unknown): Date | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  if (typeof raw === 'string' && !raw.trim()) return null;
  const date = /^\d+$/.test(String(raw).trim()) ? new Date(Number(raw) * 1000) : new Date(raw);
  return Number.isFinite(date.getTime()) ? date : null;
}

function score(raw: unknown): number | null {
  const object = asRecord(raw);
  const value = object.current ?? object.display ?? object.normaltime ?? raw;
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function name(raw: unknown): string | null {
  const value = asRecord(raw).name;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function fetchKnockoutMatch(externalApiId: string) {
  const detail = asRecord(await requestSportsApiPro(`/api/match/${externalApiId}`));
  const direct = asRecord(detail.match);
  const match = Object.keys(direct).length ? direct : asRecord(asRecord(detail.data).event);
  const startDateTime = kickoff(match.startTime ?? match.startTimestamp ?? detail.startTime ?? detail.timestamp);
  if (detail.success === false || !Object.keys(match).length || !startDateTime) {
    throw new Error(`SportsApiPro no devolvió el detalle del partido ${externalApiId}`);
  }
  const status = asRecord(match.status);
  return {
    externalApiId, startDateTime,
    homeTeam: name(match.homeTeam ?? match.home),
    awayTeam: name(match.awayTeam ?? match.away),
    homeScore: score(match.homeScore),
    awayScore: score(match.awayScore),
    status: sportsMatchStatus(status.type ?? status.description ?? status.code ?? match.status),
  };
}

export async function persistLeagueKnockoutStageByIdEnApi(leagueIdEnApi: number) {
  const em = orm.em.fork();
  const league = await em.findOne(League, { idEnApi: leagueIdEnApi });
  if (!league) throw new Error('league must exist locally. Use superadmin sync first.');
  if (!league.knockoutStage) {
    return { skipped: true, message: 'La liga seleccionada no tiene fase eliminatoria.', league };
  }
  const ultSeason = await em.findOne(UltSeason, { league: league.id });
  if (!ultSeason) throw new Error('ultSeason must exist locally. Use superadmin ultSeason sync first.');

  const payload = asRecord(await requestSportsApiPro(`/api/tournament/${league.idEnApi}/season/${ultSeason.idEnApi}/knockout`));
  if (payload.success === false) throw new Error('SportsApiPro no devolvió el cuadro de eliminatorias');
  const cupTrees = asArray(asRecord(payload.data).cupTrees);
  const eventsByRound = new Map<number, Set<string>>();
  for (const tree of cupTrees) {
    for (const item of asArray(asRecord(tree).rounds)) {
      const round = asRecord(item);
      const order = Number(round.order);
      if (!Number.isSafeInteger(order) || order <= 0) continue;
      const ids = eventsByRound.get(order) ?? new Set<string>();
      for (const item of asArray(round.blocks)) {
        const block = asRecord(item);
        for (const event of asArray(block.events)) {
          const id = asRecord(event).id ?? event;
          if ((typeof id === 'number' || typeof id === 'string') && Number.isSafeInteger(Number(id)) && Number(id) > 0) {
            ids.add(String(Number(id)));
          }
        }
      }
      eventsByRound.set(order, ids);
    }
  }

  const seasonKey = `${ultSeason.idEnApi}-knockout`;
  const summary = { cupTrees: cupTrees.length, createdMatchdays: 0, updatedMatchdays: 0, createdMatches: 0, updatedMatches: 0, seasonKey };
  const imported = new Set<string>();
  for (const [matchdayNumber, eventIds] of eventsByRound) {
    const games: Awaited<ReturnType<typeof fetchKnockoutMatch>>[] = [];
    for (const eventId of eventIds) {
      if (imported.has(eventId)) continue;
      games.push(await fetchKnockoutMatch(eventId));
      imported.add(eventId);
    }
    if (!games.length) continue;

    const starts = games.map(game => game.startDateTime.getTime());
    const startDate = new Date(Math.min(...starts));
    const endDate = new Date(Math.max(...starts));
    const autoUpdateAt = closureTime(games);
    await em.transactional(async tx => {
      const lockedLeague = await tx.findOneOrFail(League, league.id!, { lockMode: LockMode.PESSIMISTIC_WRITE });
      let matchday = await tx.findOne(Matchday, { league: lockedLeague, season: seasonKey, matchdayNumber });
      if (!matchday) {
        matchday = tx.create(Matchday, { league: lockedLeague, season: seasonKey, matchdayNumber, startDate, endDate,
          autoUpdateAt, status: 'scheduled', createdAt: new Date(), updatedAt: new Date() });
        summary.createdMatchdays++;
      } else if (!matchday.closureCompletedAt) {
        matchday.startDate = startDate;
        matchday.endDate = endDate;
        if (!matchday.autoUpdateAt) matchday.autoUpdateAt = autoUpdateAt;
        summary.updatedMatchdays++;
      }

      for (const game of games) {
        const existing = await tx.findOne(GameMatch, { externalApiId: game.externalApiId }, { populate: ['matchday'] });
        if (existing) {
          // Closed fixtures may already have points and immutable lineups referring to their original date.
          if (existing.matchday.closureCompletedAt || matchday.closureCompletedAt) continue;
          tx.assign(existing, { ...game, matchday, league: lockedLeague,
            homeTeam: game.homeTeam ?? existing.homeTeam, awayTeam: game.awayTeam ?? existing.awayTeam });
          summary.updatedMatches++;
        } else {
          const pendingRecovery = game.status === 'postponed' || (Boolean(matchday.closureCompletedAt) && game.status !== 'cancelled');
          tx.create(GameMatch, { ...game, matchday, league: lockedLeague,
            homeTeam: game.homeTeam ?? 'TBD', awayTeam: game.awayTeam ?? 'TBD',
            pendingRecovery, pendingOriginalStart: pendingRecovery ? game.startDateTime : null,
            createdAt: new Date(), updatedAt: new Date() });
          summary.createdMatches++;
        }
      }
    });
  }

  return { skipped: false, league, ultSeason, summary };
}
