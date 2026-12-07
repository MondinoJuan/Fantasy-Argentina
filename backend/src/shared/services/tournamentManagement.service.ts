import type { EntityManager } from '@mikro-orm/core';
import { Participant } from '../../Entities/Participant/participant.entity.js';
import { PendingTransfer } from '../../Entities/PendingTransfer/pendingTransfer.entity.js';
import { PlayerOwnership } from '../../Entities/PlayerOwnership/playerOwnership.entity.js';
import { Tournament } from '../../Entities/Tournament/tournament.entity.js';
import { isEnumValue, TRANSFER_MODES } from '../domain-enums.js';
import { GameRuleError } from '../domain/game-rules.js';
import { lockTournament } from './gameEconomy.service.js';

type Actor = { id: number; type: string };

export function assertOrganizer(tournament: Tournament, actor: Actor) {
  if (actor.type !== 'SUPERADMIN' && tournament.creatorUserId !== actor.id) {
    throw new GameRuleError('Solo el organizador puede administrar el torneo.', 403);
  }
  // Organizer controls are frozen while the draft is choosing players.
  if (tournament.initialDrawState === 'drafting') throw new GameRuleError('No se puede administrar el torneo mientras se juega el draft.');
}

export function tournamentSettings(input: Record<string, unknown>) {
  const result: Partial<Tournament> = {};
  if (input.transferMode !== undefined) {
    if (!isEnumValue(TRANSFER_MODES, input.transferMode)) throw new GameRuleError('Modalidad de transferencias inválida.', 400);
    result.transferMode = input.transferMode;
  }
  if (input.participantLimit !== undefined) {
    const limit = input.participantLimit;
    if (limit !== null && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 2147483647)) {
      throw new GameRuleError('El cupo debe ser un entero positivo.', 400);
    }
    result.participantLimit = limit;
  }
  if (input.registrationOpen !== undefined) {
    if (typeof input.registrationOpen !== 'boolean') throw new GameRuleError('Estado de inscripción inválido.', 400);
    result.registrationOpen = input.registrationOpen;
  }
  for (const key of ['startAllowedAt', 'registrationClosesAt'] as const) {
    const value = input[key];
    if (value === undefined) continue;
    const date = typeof value === 'string' ? new Date(value) : null;
    if (value !== null && (!date || !Number.isFinite(date.getTime()))) throw new GameRuleError('Ingresá una fecha y hora válidas.', 400);
    result[key] = date;
  }
  return result;
}

export async function assertRegistrationOpen(em: EntityManager, tournament: Tournament) {
  if (tournament.mode === 'draft' && tournament.initialDrawState !== 'waiting') {
    throw new GameRuleError('Este torneo es un draft que ya arrancó: no admite nuevos participantes.');
  }
  if (tournament.registrationOpen === false || (tournament.registrationClosesAt && tournament.registrationClosesAt <= new Date())
    || ['finished', 'archived'].includes(tournament.status)) throw new GameRuleError('La inscripción al torneo está cerrada.');
  if (tournament.participantLimit != null) {
    const members = await em.find(Participant, { tournament, retiredAt: null });
    if (members.length >= tournament.participantLimit) throw new GameRuleError('El torneo alcanzó su cupo de participantes.');
  }
}

export async function manageTournament(em: EntityManager, id: number, input: Record<string, unknown>, actor: Actor) {
  return em.transactional(async tx => {
    const tournament = await lockTournament(tx, id);
    assertOrganizer(tournament, actor);
    const settings = tournamentSettings(input);
    if (settings.transferMode !== undefined && settings.transferMode !== tournament.transferMode && tournament.initialDrawState !== 'waiting') {
      throw new GameRuleError('La modalidad de transferencias se puede cambiar hasta el arranque.');
    }
    if (settings.startAllowedAt !== undefined && tournament.initialDrawState !== 'waiting') {
      if ((settings.startAllowedAt?.getTime() ?? null) !== (tournament.startAllowedAt?.getTime() ?? null)) {
        throw new GameRuleError('El torneo ya empezó.');
      }
    }
    if (settings.participantLimit != null && (await tx.find(Participant, { tournament, retiredAt: null })).length > settings.participantLimit) {
      throw new GameRuleError('El cupo no puede ser menor al número de participantes activos.');
    }
    Object.assign(tournament, settings);
    return tournament;
  });
}

export async function handOverTournament(em: EntityManager, id: number, participantId: number, actor: Actor) {
  if (!Number.isSafeInteger(participantId) || participantId < 1) throw new GameRuleError('Elegí un participante activo.', 400);
  return em.transactional(async tx => {
    const tournament = await lockTournament(tx, id);
    assertOrganizer(tournament, actor);
    const participant = await tx.findOneOrFail(Participant, { id: participantId, tournament, retiredAt: null });
    tournament.creatorUserId = Number(participant.user?.id ?? participant.user);
    return tournament;
  });
}

export async function deleteTournament(em: EntityManager, id: number, actor: Actor) {
  return em.transactional(async tx => {
    const tournament = await lockTournament(tx, id);
    assertOrganizer(tournament, actor);
    // Remove rows with restrictive composite FKs before MySQL cascades through the tournament.
    await tx.nativeDelete(PendingTransfer, { tournament });
    await tx.nativeDelete(PlayerOwnership, { tournament });
    await tx.nativeDelete(Tournament, { id });
  });
}
