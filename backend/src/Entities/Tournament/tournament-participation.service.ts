import { drawInitialSquads } from '../../shared/domain/initial-draw.js';
import { GameRuleError } from '../../shared/domain/game-rules.js';
import { PlayerOwnership } from '../PlayerOwnership/playerOwnership.entity.js';
import { EntityManager } from '@mikro-orm/core';
import { MARKET_ORIGINS, PARTICIPANT_FORMATIONS, PLAYER_POSITIONS, SQUAD_ACQUISITION_TYPES, type ParticipantFormation, type PlayerPosition } from '../../shared/domain-enums.js';
import { DependantPlayer } from '../DependantPlayer/dependantPlayer.entity.js';
import { Matchday } from '../Matchday/matchday.entity.js';
import { MatchdayMarket } from '../MatchdayMarket/matchdayMarket.entity.js';
import { Participant } from '../Participant/participant.entity.js';
import { ParticipantSquad } from '../ParticipantSquad/participantSquad.entity.js';
import { RealPlayer } from '../RealPlayer/realPlayer.entity.js';
import { getTeamIdsByLeague } from '../RealTeamLeagueParticipation/realTeamLeagueParticipation.service.js';
import { Tournament } from './tournament.entity.js';
import { selectMarketPlayers } from '../../shared/services/marketPlayers.service.js';
import { getRealPlayerLeagueTranslatedValuesMap } from '../RealPlayerLeagueValue/realPlayerLeagueValue.service.js';
import { findMatchdayBidDeadlines } from '../../shared/services/matchdayBidDeadline.service.js';
import { UltSeason } from '../UltSeason/ultSeason.entity.js';

const DEFAULT_FORMATION: ParticipantFormation = PARTICIPANT_FORMATIONS[0];

function pickRandom<T>(values: T[], limit: number): T[] {
  const clone = [...values];
  const selected: T[] = [];

  while (clone.length > 0 && selected.length < limit) {
    const index = Math.floor(Math.random() * clone.length);
    selected.push(clone[index]);
    clone.splice(index, 1);
  }

  return selected;
}

function getRequiredPlayersByPosition(formation: ParticipantFormation): Record<PlayerPosition, number> {
  const [defendersRaw, midfieldersRaw, forwardsRaw] = formation.split('-').map((chunk) => Number.parseInt(chunk, 10));

  return {
    goalkeeper: 1,
    defender: Number.isFinite(defendersRaw) ? defendersRaw : 4,
    midfielder: Number.isFinite(midfieldersRaw) ? midfieldersRaw : 4,
    forward: Number.isFinite(forwardsRaw) ? forwardsRaw : 2,
  };
}

/**
 * Date whose bids are still open; null between seasons or when the last remaining date already closed bids.
 * Prefers the season recorded in UltSeason, but falls back to any season so a newly synced season works
 * even if UltSeason was not updated yet (old dates have expired deadlines, so they never qualify).
 */
async function getCurrentMatchday(tournament: Tournament, entityManager: EntityManager): Promise<Matchday | null> {
  const now = new Date();
  const latest = await entityManager.findOne(UltSeason, { league: tournament.league });
  const season = latest && String(latest.idEnApi);
  const candidates = await entityManager.find(Matchday, {
    league: tournament.league,
    closureCompletedAt: null, status: { $in: ['scheduled', 'upcoming', 'in_progress', 'postponed'] },
    $or: [{ autoUpdateAt: null }, { autoUpdateAt: { $gt: now } }],
  });
  const deadlines = await findMatchdayBidDeadlines(entityManager, candidates);
  const open = candidates
    .filter(date => (deadlines.get(date.id!)?.getTime() ?? 0) > now.getTime())
    .sort((left, right) => left.startDate.getTime() - right.startDate.getTime() || left.id! - right.id!);
  const inLatestSeason = season ? open.find(date => date.season === season || date.season === `${season}-knockout`) : undefined;
  return inLatestSeason ?? open[0] ?? null;
}

async function getTournamentReservedRealPlayerIds(tournament: Tournament, entityManager: EntityManager): Promise<Set<number>> {
  const reservedIds = new Set<number>();
  for (const row of await entityManager.find(PlayerOwnership, { tournament, owner: { $ne: null } })) reservedIds.add(Number((row.realPlayer as any)?.id ?? row.realPlayer));
  const markets = await entityManager.find(MatchdayMarket, { tournament, closedAt: null });
  const squads = await entityManager.find(ParticipantSquad, { participant: { tournament }, releaseDate: null });
  for (const squad of squads) for (const id of [...squad.startingRealPlayersIds, ...squad.substitutesRealPlayersIds]) if (id > 0) reservedIds.add(id);
  const ids = markets.flatMap(m => m.dependantPlayerIds);
  if (ids.length) for (const d of await entityManager.find(DependantPlayer, { id: { $in: ids } })) reservedIds.add(Number((d.realPlayer as any)?.id ?? d.realPlayer));
  return reservedIds;
}

async function createDependantPlayersForSelection(tournament: Tournament, players: RealPlayer[], entityManager: EntityManager): Promise<number[]> {
  const createdDependantPlayers: DependantPlayer[] = [];

  for (const player of players) {
    const dependantPlayer = await entityManager.findOne(DependantPlayer, { tournament, realPlayer: player }) ?? entityManager.create(DependantPlayer, {
      tournament,
      realPlayer: player,
      marketValue: 0,
    } as any);

    entityManager.persist(dependantPlayer);
    createdDependantPlayers.push(dependantPlayer);
  }

  if (createdDependantPlayers.length > 0) {
    await entityManager.flush();
  }

  return createdDependantPlayers
    .map((dependantPlayer) => dependantPlayer.id)
    .filter((id): id is number => typeof id === 'number' && Number.isFinite(id) && id > 0);
}

async function assignInitialSquadToParticipant(tournament: Tournament, participant: Participant, entityManager: EntityManager, formation: ParticipantFormation = DEFAULT_FORMATION): Promise<number[]> {
  const required = getRequiredPlayersByPosition(formation);
  const reservedIds = await getTournamentReservedRealPlayerIds(tournament, entityManager);
  const leagueId = Number((tournament.league as any)?.id ?? tournament.league);
  if (!Number.isFinite(leagueId) || leagueId <= 0) {
    throw new Error(`invalid leagueId for tournament ${tournament.id ?? 'new'}`);
  }
  const teamIds = await getTeamIdsByLeague(entityManager as any, leagueId);
  if (teamIds.length === 0) {
    throw new Error(`no real teams available for league ${leagueId}`);
  }

  const availablePlayers = await entityManager.find(RealPlayer, {
    active: true,
    id: { $nin: [...reservedIds] },
    position: { $in: [...PLAYER_POSITIONS] },
    realTeam: { $in: teamIds },
  });

  const groupedPlayers: Record<PlayerPosition, RealPlayer[]> = {
    goalkeeper: [],
    defender: [],
    midfielder: [],
    forward: [],
  };

  for (const player of availablePlayers) {
    groupedPlayers[player.position].push(player);
  }

  for (const position of PLAYER_POSITIONS) {
    if (groupedPlayers[position].length < required[position]) {
      throw new GameRuleError('No hay suficientes jugadores libres para completar los once titulares');
    }
  }

  const selectedPlayers: RealPlayer[] = [
    ...pickRandom(groupedPlayers.forward, required.forward),
    ...pickRandom(groupedPlayers.midfielder, required.midfielder),
    ...pickRandom(groupedPlayers.defender, required.defender),
    ...pickRandom(groupedPlayers.goalkeeper, required.goalkeeper),
  ];
  return persistInitialSquad(tournament, participant, selectedPlayers, entityManager, formation);
}

async function persistInitialSquad(tournament: Tournament, participant: Participant, selectedPlayers: RealPlayer[], entityManager: EntityManager, formation: ParticipantFormation = DEFAULT_FORMATION): Promise<number[]> {
  const selectedPlayerIds = selectedPlayers
    .map((player) => player.id)
    .filter((id): id is number => typeof id === 'number');

  await createDependantPlayersForSelection(tournament, selectedPlayers, entityManager);

  entityManager.create(ParticipantSquad, {
    participant,
    startingRealPlayersIds: selectedPlayerIds,
    substitutesRealPlayersIds: [],
    formation,
    acquisitionDate: new Date(),
    purchasePrice: 0,
    acquisitionType: SQUAD_ACQUISITION_TYPES[0],
  } as any);

  return selectedPlayerIds;
}

async function addMarketPlayersForNewParticipant(tournament: Tournament, quantity: number, entityManager: EntityManager, excludedRealPlayerIds: number[] = []): Promise<void> {
  if (quantity <= 0) {
    return;
  }

  const matchday = await getCurrentMatchday(tournament, entityManager);
  // Without an open date (receso, fin de temporada, fecha en juego) the squad is still assigned;
  // the next league closure publishes 3 players per active participant for the following date.
  if (!matchday) return;
  const reservedIds = await getTournamentReservedRealPlayerIds(tournament, entityManager);
  const leagueId = Number((tournament.league as any)?.id ?? tournament.league);
  if (!Number.isFinite(leagueId) || leagueId <= 0) {
    throw new Error(`invalid leagueId for tournament ${tournament.id ?? 'new'}`);
  }
  const teamIds = await getTeamIdsByLeague(entityManager as any, leagueId);
  if (teamIds.length === 0) {
    throw new Error(`no real teams available for league ${leagueId}`);
  }

  for (const excludedId of excludedRealPlayerIds) {
    reservedIds.add(excludedId);
  }

  const candidates = await entityManager.find(RealPlayer, {
    active: true,
    id: { $nin: [...reservedIds] },
    realTeam: { $in: teamIds },
  });

  if (candidates.length < quantity) {
    throw new GameRuleError('No hay suficientes jugadores libres para completar el mercado');
  }

  const chosenPlayers = await selectMarketPlayers(entityManager, tournament, candidates, quantity);
  await entityManager.flush();

  entityManager.create(MatchdayMarket, {
    tournament,
    matchday,
    dependantPlayerIds: chosenPlayers.map(player => player.id!),
    minimumPrice: 100,
    origin: MARKET_ORIGINS[0],
    creationDate: new Date(),
  } as any);
}

async function setupParticipantAfterJoin(tournament: Tournament, participant: Participant, entityManager: EntityManager): Promise<void> {
  // Registering in the lobby never assigns a squad or publishes a market.
  if (tournament.initialDrawState === 'waiting') return;
  // Draft tournaments admit nobody after the start (also enforced by assertRegistrationOpen).
  if (tournament.mode === 'draft') throw new GameRuleError('Este torneo es un draft: no se admiten participantes después del arranque.');
  if (participant.id && await entityManager.findOne(ParticipantSquad, { participant, acquisitionType: SQUAD_ACQUISITION_TYPES[0] })) return;
  const selectedIds = await assignInitialSquadToParticipant(tournament, participant, entityManager);
  await addMarketPlayersForNewParticipant(tournament, 3, entityManager, selectedIds);
  await entityManager.flush();
  participant.playingSince = new Date();
}

/** Called once inside the league/participant transaction, before the completion marker. */
async function drawTournamentInitialSquads(tournament: Tournament, participants: Participant[], entityManager: EntityManager) {
  if (!participants.length) throw new GameRuleError('No hay participantes para sortear');
  if (await entityManager.findOne(ParticipantSquad, { participant: { tournament } })) throw new GameRuleError('El torneo ya tiene planteles; no se puede repetir el sorteo');
  const teamIds = await getTeamIdsByLeague(entityManager as any, Number((tournament.league as any)?.id ?? tournament.league));
  const reserved = await getTournamentReservedRealPlayerIds(tournament, entityManager);
  const available = await entityManager.find(RealPlayer, { active: true, realTeam: { $in: teamIds }, id: { $nin: [...reserved] }, position: { $in: [...PLAYER_POSITIONS] } });
  if (available.length < participants.length * 14) throw new GameRuleError('Faltan jugadores libres para los once titulares y los tres jugadores de mercado por participante');
  // Quality = the player's league price. It exists for every player from the start of the season, needs no
  // provider calls, and evolves smoothly with form, so one isolated great match does not make a weak player the best.
  const leagueId = Number((tournament.league as any)?.id ?? tournament.league);
  const prices = await getRealPlayerLeagueTranslatedValuesMap(entityManager, leagueId, available.map(p => p.id!));
  const quality = new Map<number, number>();
  for (const [id, price] of prices) if (typeof price === 'number' && Number.isFinite(price) && price > 0) quality.set(id, price);
  const rated = available.filter(p => quality.has(p.id!));
  const required = getRequiredPlayersByPosition(DEFAULT_FORMATION);
  for (const position of PLAYER_POSITIONS) {
    if (rated.filter(p => p.position === position).length < required[position] * participants.length) {
      throw new GameRuleError('Faltan jugadores con cotización para completar el sorteo equilibrado. La sala de espera se conserva.');
    }
  }
  const selection = drawInitialSquads(rated as Array<RealPlayer & { id: number }>, participants.map(p => p.id!), quality);
  const averages: Record<string, number> = {};
  // Assign ALL squads before publishing ANY market, avoiding priority by join order.
  for (const participant of participants) {
    const players = selection.get(participant.id!)!;
    await persistInitialSquad(tournament, participant, players, entityManager);
    averages[String(participant.id)] = players.reduce((sum, p) => sum + quality.get(p.id!)!, 0) / 11;
  }
  await entityManager.flush();
  // The market is published by startTournament once the tournament is marked as playing (replenishTournamentMarket).
  return { criterion: 'league_price_mean', participantCount: participants.length, averages,
    qualityByPlayer: Object.fromEntries([...selection.values()].flat().map(p => [p.id!, { price: quality.get(p.id!)! }])),
    realPlayerIdsByParticipant: Object.fromEntries([...selection].map(([id, players]) => [id, players.map(p => p.id!)])) };
}

export { getCurrentMatchday, setupParticipantAfterJoin, drawTournamentInitialSquads, addMarketPlayersForNewParticipant, createDependantPlayersForSelection, getTournamentReservedRealPlayerIds };
