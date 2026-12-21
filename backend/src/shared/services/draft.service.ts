import type { Request, Response } from 'express';
import type { EntityManager } from '@mikro-orm/core';
import { orm } from '../db/orm.js';
import { Tournament } from '../../Entities/Tournament/tournament.entity.js';
import { Participant } from '../../Entities/Participant/participant.entity.js';
import { ParticipantSquad } from '../../Entities/ParticipantSquad/participantSquad.entity.js';
import { RealPlayer } from '../../Entities/RealPlayer/realPlayer.entity.js';
import { DraftPick } from '../../Entities/DraftPick/draftPick.entity.js';
import { getTeamIdsByLeague } from '../../Entities/RealTeamLeagueParticipation/realTeamLeagueParticipation.service.js';
import { getRealPlayerLeagueTranslatedValuesMap } from '../../Entities/RealPlayerLeagueValue/realPlayerLeagueValue.service.js';
import {
  createDependantPlayersForSelection, getTournamentReservedRealPlayerIds,
} from '../../Entities/Tournament/tournament-participation.service.js';
import { GameRuleError, entityId, normalizeSquad } from '../domain/game-rules.js';
import {
  DRAFT_SQUAD_SIZE, DRAFT_TURN_MS, bestFormation, currentDraftTurn, drawDraftOrder, formationNeeds, middlePricePool,
  missingAfterDraft, type DraftPickRecord,
} from '../domain/draft.js';
import { PLAYER_POSITIONS } from '../domain-enums.js';
import { gameTransaction } from './gameEconomy.service.js';
import { replenishTournamentMarket } from './marketReplenishment.service.js';

type Actor = { id: number; type: string };

// ---------------------------------------------------------------- presence (single backend instance)
interface DraftStream { participantId: number | null; res: Response }
const streams = new Map<number, Set<DraftStream>>();

/** Participants with at least one open draft stream ("en línea"). */
export function onlineParticipants(tournamentId: number): Set<number> {
  return new Set([...(streams.get(tournamentId) ?? [])].map(stream => stream.participantId).filter((id): id is number => id !== null));
}

function send(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** Pushes the full public state to every open stream of the tournament. Never throws. */
export async function broadcastDraft(tournamentId: number) {
  const listeners = streams.get(tournamentId);
  if (!listeners?.size) return;
  try {
    const state = await draftState(orm.em.fork(), tournamentId);
    for (const stream of listeners) send(stream.res, 'state', state);
  } catch (error: any) { console.error(`[draft][tournament=${tournamentId}] broadcast`, error?.message ?? error); }
}

/** GET /tournaments/:id/draft-stream — SSE read with fetch (keeps the Authorization header). */
export async function openDraftStream(req: Request, res: Response, tournamentId: number, actor: Actor) {
  const em = orm.em.fork();
  const tournament = await em.findOneOrFail(Tournament, { id: tournamentId });
  if (tournament.mode !== 'draft') throw new GameRuleError('Este torneo no es un draft.', 400);
  const participant = await em.findOne(Participant, { tournament, user: actor.id, retiredAt: null });
  res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
  const stream: DraftStream = { participantId: participant?.id ?? null, res };
  if (!streams.has(tournamentId)) streams.set(tournamentId, new Set());
  streams.get(tournamentId)!.add(stream);
  send(res, 'state', await draftState(em, tournamentId));
  void broadcastDraft(tournamentId); // others see this participant online
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(keepAlive);
    streams.get(tournamentId)?.delete(stream);
    if (stream.participantId !== null && !onlineParticipants(tournamentId).has(stream.participantId)) void dropReady(tournamentId, stream.participantId);
    else void broadcastDraft(tournamentId);
  });
}

/** "Listo" is lost on disconnect, but only in the lobby: during the draft a disconnection cancels nothing. */
async function dropReady(tournamentId: number, participantId: number) {
  try {
    const em = orm.em.fork();
    const tournament = await em.findOne(Tournament, { id: tournamentId });
    if (tournament?.initialDrawState === 'waiting') await em.nativeUpdate(Participant, { id: participantId }, { readyAt: null });
  } catch (error: any) { console.error(`[draft][tournament=${tournamentId}] ready reset`, error?.message ?? error); }
  await broadcastDraft(tournamentId);
}

// ---------------------------------------------------------------- state
export async function draftState(em: EntityManager, tournamentId: number) {
  const tournament = await em.findOneOrFail(Tournament, { id: tournamentId });
  const participants = await em.find(Participant, { tournament }, { populate: ['user'], orderBy: { id: 'asc' } });
  const picks = await em.find(DraftPick, { tournament }, { orderBy: { pickNumber: 'asc' } });
  const online = onlineParticipants(tournamentId);
  const pickedIds = picks.map(pick => pick.realPlayer ? entityId(pick.realPlayer) : null).filter((id): id is number => id !== null);
  const players = pickedIds.length ? await em.find(RealPlayer, { id: { $in: pickedIds } }) : [];
  const positionById = new Map(players.map(player => [player.id!, player.position]));
  const retired = new Set(participants.filter(p => p.retiredAt).map(p => p.id!));
  const records = toRecords(picks);
  const turn = tournament.initialDrawState === 'drafting' && tournament.draftOrder ? currentDraftTurn(tournament.draftOrder, records, retired) : null;
  return {
    tournamentId, mode: tournament.mode, state: tournament.initialDrawState, creatorUserId: tournament.creatorUserId ?? null,
    order: tournament.draftOrder ?? [], turn, turnDeadline: tournament.draftPickDeadline ?? null, turnSeconds: DRAFT_TURN_MS / 1000,
    serverNow: new Date(),
    participants: participants.map(p => {
      const own = picks.filter(pick => entityId(pick.participant) === p.id && pick.realPlayer);
      return {
        id: p.id, userId: entityId(p.user), username: (p.user as any)?.username ?? null,
        ready: Boolean(p.readyAt), online: online.has(p.id!), retired: Boolean(p.retiredAt),
        picks: own.length, formations: formationNeeds(own.map(pick => positionById.get(entityId(pick.realPlayer)) ?? 'midfielder')),
      };
    }),
    picks: picks.map(pick => ({ pickNumber: pick.pickNumber, participantId: entityId(pick.participant), phase: pick.phase,
      skipped: pick.skipped, realPlayerId: pick.realPlayer ? entityId(pick.realPlayer) : null, pickedAt: pick.pickedAt })),
  };
}

function toRecords(picks: DraftPick[]): DraftPickRecord[] {
  return picks.map(pick => ({ participantId: entityId(pick.participant), skipped: pick.skipped, phase: pick.phase }));
}

// ---------------------------------------------------------------- lobby
export async function setReady(em: EntityManager, tournamentId: number, actor: Actor, ready: boolean) {
  const result = await em.transactional(async tx => {
    const tournament = await tx.findOneOrFail(Tournament, { id: tournamentId });
    if (tournament.mode !== 'draft' || tournament.initialDrawState !== 'waiting') throw new GameRuleError('"Listo" solo se usa en la sala de espera de un draft.');
    const participant = await tx.findOne(Participant, { tournament, user: actor.id, retiredAt: null });
    if (!participant) throw new GameRuleError('No participás de este torneo.', 403);
    if (ready && !onlineParticipants(tournamentId).has(participant.id!)) throw new GameRuleError('Abrí la sala de espera para marcar "Listo".');
    participant.readyAt = ready ? new Date() : null;
    return { participantId: participant.id, ready };
  });
  void broadcastDraft(tournamentId);
  return result;
}

async function leaguePlayerPool(tx: EntityManager, tournament: Tournament) {
  const teamIds = await getTeamIdsByLeague(tx as any, entityId(tournament.league));
  if (!teamIds.length) throw new GameRuleError('La liga no tiene equipos sincronizados.');
  return { teamIds };
}

/** Called by startTournament inside its game transaction when the tournament is a draft. */
export async function beginDraft(tx: EntityManager, tournament: Tournament, participants: Participant[]) {
  if (!participants.length) throw new GameRuleError('No hay participantes en la sala.');
  const online = onlineParticipants(tournament.id!);
  const notReady = participants.filter(p => !p.readyAt || !online.has(p.id!));
  if (notReady.length) throw new GameRuleError(`Todos los participantes de la sala deben estar en "Listo" (faltan ${notReady.length}).`);
  const { teamIds } = await leaguePlayerPool(tx, tournament);
  const available = await tx.count(RealPlayer, { active: true, realTeam: { $in: teamIds }, position: { $in: [...PLAYER_POSITIONS] } });
  if (available < participants.length * (DRAFT_SQUAD_SIZE + 3)) throw new GameRuleError('La liga no tiene jugadores suficientes para 11 por participante más el mercado.');
  const now = new Date();
  for (const participant of participants) {
    tx.create(ParticipantSquad, { participant, startingRealPlayersIds: [], substitutesRealPlayersIds: [], formation: '4-4-2',
      acquisitionDate: now, purchasePrice: 0, acquisitionType: 'initial_assignment', createdAt: now, updatedAt: now } as any);
  }
  tournament.draftOrder = drawDraftOrder(participants.map(p => p.id!));
  tournament.initialDrawState = 'drafting';
  tournament.registrationOpen = false;
  tournament.draftPickDeadline = new Date(now.getTime() + DRAFT_TURN_MS);
  return { draft: true, order: tournament.draftOrder };
}

// ---------------------------------------------------------------- turns
async function draftContext(tx: EntityManager, tournament: Tournament) {
  if (tournament.mode !== 'draft' || tournament.initialDrawState !== 'drafting' || !tournament.draftOrder) throw new GameRuleError('El draft no está en curso.');
  const participants = await tx.find(Participant, { tournament }, { orderBy: { id: 'asc' } });
  const retired = new Set(participants.filter(p => p.retiredAt).map(p => p.id!));
  const picks = await tx.find(DraftPick, { tournament }, { orderBy: { pickNumber: 'asc' } });
  return { participants, retired, picks, records: toRecords(picks) };
}

async function addToSquad(tx: EntityManager, tournament: Tournament, participantId: number, player: RealPlayer) {
  const squad = await tx.findOneOrFail(ParticipantSquad, { participant: participantId, releaseDate: null });
  const starting = [...normalizeSquad(squad).startingRealPlayersIds];
  const slot = starting.findIndex(id => !id);
  if (slot < 0) throw new GameRuleError('Ya tenés 11 jugadores.');
  starting[slot] = player.id!;
  squad.startingRealPlayersIds = starting;
  Object.assign(squad, normalizeSquad(squad));
  await createDependantPlayersForSelection(tournament, [player], tx);
}

async function freePlayers(tx: EntityManager, tournament: Tournament) {
  const { teamIds } = await leaguePlayerPool(tx, tournament);
  const taken = await getTournamentReservedRealPlayerIds(tournament, tx);
  return tx.find(RealPlayer, { active: true, realTeam: { $in: teamIds }, position: { $in: [...PLAYER_POSITIONS] },
    ...(taken.size ? { id: { $nin: [...taken] } } : {}) });
}

/** Move to the next turn; retired participants' turns are consumed at once; the end of the draft finishes it. */
async function advance(tx: EntityManager, tournament: Tournament, ctx: Awaited<ReturnType<typeof draftContext>>) {
  for (;;) {
    const turn = currentDraftTurn(tournament.draftOrder!, ctx.records, ctx.retired);
    if (!turn) return finishDraft(tx, tournament, ctx);
    if (!ctx.retired.has(turn.participantId)) {
      tournament.draftPickDeadline = new Date(Date.now() + DRAFT_TURN_MS);
      return null;
    }
    tx.create(DraftPick, { tournament, participant: turn.participantId, realPlayer: null, pickNumber: turn.pickNumber,
      phase: turn.phase, skipped: true, pickedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
    ctx.records.push({ participantId: turn.participantId, skipped: true, phase: turn.phase });
  }
}

/** POST /tournaments/:id/draft-pick — only the participant whose turn it is, before the deadline. */
export async function makePick(em: EntityManager, tournamentId: number, actor: Actor, realPlayerId: number) {
  if (!Number.isSafeInteger(realPlayerId) || realPlayerId <= 0) throw new GameRuleError('Elegí un jugador válido.', 400);
  const result = await gameTransaction(em, tournamentId, 'draft_pick', async (tx, tournament) => {
    const ctx = await draftContext(tx, tournament);
    const turn = currentDraftTurn(tournament.draftOrder!, ctx.records, ctx.retired);
    if (!turn) throw new GameRuleError('El draft ya terminó.');
    const participant = ctx.participants.find(p => p.id === turn.participantId)!;
    if (actor.type !== 'SUPERADMIN' && entityId(participant.user) !== actor.id) throw new GameRuleError('No es tu turno.', 409);
    if (tournament.draftPickDeadline && tournament.draftPickDeadline.getTime() <= Date.now()) throw new GameRuleError('Terminó el tiempo de tu turno.', 409);
    const free = await freePlayers(tx, tournament);
    const player = free.find(row => row.id === realPlayerId);
    if (!player) throw new GameRuleError('Ese jugador ya fue elegido o no pertenece a la liga.', 409);
    await addToSquad(tx, tournament, participant.id!, player);
    tx.create(DraftPick, { tournament, participant, realPlayer: player, pickNumber: turn.pickNumber, phase: turn.phase,
      skipped: false, pickedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
    ctx.records.push({ participantId: participant.id!, skipped: false, phase: turn.phase });
    const finished = await advance(tx, tournament, ctx);
    return { pickNumber: turn.pickNumber, realPlayerId, finished: Boolean(finished) };
  });
  void broadcastDraft(tournamentId);
  return result;
}

/** Expired turn: skipped without an automatic choice (recovered later). */
export async function expireDraftTurn(tournamentId: number) {
  const changed = await gameTransaction(orm.em.fork(), tournamentId, 'draft_turn_expired', async (tx, tournament) => {
    if (tournament.initialDrawState !== 'drafting' || !tournament.draftPickDeadline || tournament.draftPickDeadline.getTime() > Date.now()) return false;
    const ctx = await draftContext(tx, tournament);
    const turn = currentDraftTurn(tournament.draftOrder!, ctx.records, ctx.retired);
    if (turn) {
      tx.create(DraftPick, { tournament, participant: turn.participantId, realPlayer: null, pickNumber: turn.pickNumber,
        phase: turn.phase, skipped: true, pickedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
      ctx.records.push({ participantId: turn.participantId, skipped: true, phase: turn.phase });
    }
    await advance(tx, tournament, ctx);
    return true;
  });
  if (changed) await broadcastDraft(tournamentId);
}

/** Missing players → random free players of middle price; best formation; market; the tournament starts playing. */
async function finishDraft(tx: EntityManager, tournament: Tournament, ctx: Awaited<ReturnType<typeof draftContext>>) {
  const missing = missingAfterDraft(tournament.draftOrder!, ctx.records, ctx.retired);
  const autoCompleted: Record<string, number> = {};
  let pickNumber = ctx.records.length;
  for (const participantId of tournament.draftOrder!) {
    const needed = missing.get(participantId) ?? 0;
    if (!needed) continue;
    const free = await freePlayers(tx, tournament);
    const prices = await getRealPlayerLeagueTranslatedValuesMap(tx, entityId(tournament.league), free.map(p => p.id!));
    const priced = free.filter(p => typeof prices.get(p.id!) === 'number');
    const pool = middlePricePool(priced.length >= needed ? priced : free, p => prices.get(p.id!) ?? 0, needed);
    if (pool.length < needed) throw new GameRuleError('No quedan jugadores libres para completar los planteles.');
    for (let i = 0; i < needed; i++) {
      const player = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      await addToSquad(tx, tournament, participantId, player);
      tx.create(DraftPick, { tournament, participant: participantId, realPlayer: player, pickNumber: ++pickNumber, phase: 'auto',
        skipped: false, pickedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
    }
    autoCompleted[String(participantId)] = needed;
    await tx.flush();
  }
  // Default formation that best fits each eleven; the participant can change it afterwards.
  const active = ctx.participants.filter(p => !ctx.retired.has(p.id!));
  for (const participant of active) {
    const squad = await tx.findOneOrFail(ParticipantSquad, { participant, releaseDate: null });
    const ids = normalizeSquad(squad).startingRealPlayersIds.filter(Boolean);
    const players = ids.length ? await tx.find(RealPlayer, { id: { $in: ids } }) : [];
    const arranged = bestFormation(players.map(p => ({ id: p.id!, position: p.position })));
    squad.formation = arranged.formation as any;
    squad.startingRealPlayersIds = arranged.slots;
    squad.substitutesRealPlayersIds = [];
    squad.captainRealPlayerId = null;
    Object.assign(squad, normalizeSquad(squad));
  }
  await tx.flush();
  const now = new Date();
  // Clause waiting days count from the end of the draft.
  const created = tournament.creationDate ? new Date(tournament.creationDate).getTime() : NaN;
  const enabled = tournament.clauseEnableDate ? new Date(tournament.clauseEnableDate).getTime() : NaN;
  if (Number.isFinite(created) && Number.isFinite(enabled)) tournament.clauseEnableDate = new Date(now.getTime() + Math.max(0, enabled - created));
  for (const participant of active) { participant.playingSince = now; participant.readyAt = null; }
  tournament.initialDrawCompletedAt = now;
  tournament.initialDrawState = 'completed';
  tournament.status = 'active';
  tournament.draftPickDeadline = null;
  tournament.initialDrawSummary = { criterion: 'draft', order: tournament.draftOrder, autoCompleted };
  await tx.flush();
  // Same rule as the standard start: 3 players per active participant for the date with open bids, if any.
  await replenishTournamentMarket(tx, tournament);
  return { finished: true };
}

// ---------------------------------------------------------------- ticker
let ticker: NodeJS.Timeout | null = null;
let ticking = false;

/** Restart: running drafts get a fresh turn (downtime never skips turns). Then expired turns are checked every 2 s. */
export async function startDraftTicker() {
  if (ticker) return;
  try {
    await orm.em.fork().nativeUpdate(Tournament, { initialDrawState: 'drafting' }, { draftPickDeadline: new Date(Date.now() + DRAFT_TURN_MS) });
  } catch (error: any) { console.error('[draft] resume', error?.message ?? error); }
  ticker = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      const due = await orm.em.fork().find(Tournament, { initialDrawState: 'drafting', draftPickDeadline: { $lte: new Date() } });
      for (const tournament of due) {
        try { await expireDraftTurn(tournament.id!); }
        catch (error: any) { console.error(`[draft][tournament=${tournament.id}] expire`, error?.message ?? error); }
      }
    } catch (error: any) { console.error('[draft] tick', error?.message ?? error); }
    finally { ticking = false; }
  }, 2_000);
}
