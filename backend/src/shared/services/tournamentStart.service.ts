import { EntityManager } from '@mikro-orm/core';
import { Participant } from '../../Entities/Participant/participant.entity.js';
import { drawTournamentInitialSquads } from '../../Entities/Tournament/tournament-participation.service.js';
import { GameRuleError, entityId } from '../domain/game-rules.js';
import { gameTransaction } from './gameEconomy.service.js';
import { beginDraft, broadcastDraft } from './draft.service.js';
import { replenishTournamentMarket } from './marketReplenishment.service.js';

export async function startTournament(em: EntityManager, tournamentId: number, actor: { id: number; type: string }) {
  const result = await startTournamentTransaction(em, tournamentId, actor);
  if ((result as any).draft) void broadcastDraft(tournamentId);
  return result;
}

async function startTournamentTransaction(em: EntityManager, tournamentId: number, actor: { id: number; type: string }) {
  return gameTransaction(em, tournamentId, 'initial_assignment', async (tx, tournament) => {
    if (actor.type !== 'SUPERADMIN' && (tournament.creatorUserId !== actor.id
      || !await tx.findOne(Participant, { tournament, user: actor.id, retiredAt: null }))) {
      throw new GameRuleError('Solo el creador puede arrancar el torneo', 403);
    }
    if (tournament.initialDrawState !== 'waiting') return { alreadyStarted: true, summary: tournament.initialDrawSummary ?? null };
    if (['finished', 'archived'].includes(tournament.status)) throw new GameRuleError('Este torneo no puede iniciarse');
    if (tournament.startAllowedAt && tournament.startAllowedAt > new Date()) throw new GameRuleError('Todavía no llegó la fecha de inicio programada.');
    const participants = await tx.find(Participant, { tournament, retiredAt: null }, { orderBy: { id: 'asc' } });
    // Draft: squads are picked by turns; the tournament starts playing when the draft finishes.
    if (tournament.mode === 'draft') return { alreadyStarted: false, tournamentId: entityId(tournament), ...(await beginDraft(tx, tournament, participants)) };
    const summary = await drawTournamentInitialSquads(tournament, participants, tx);
    tournament.initialDrawCompletedAt = new Date();
    // The configured clause waiting period starts with the tournament, not with the lobby.
    const created = tournament.creationDate ? new Date(tournament.creationDate).getTime() : NaN;
    const enabled = tournament.clauseEnableDate ? new Date(tournament.clauseEnableDate).getTime() : NaN;
    if (Number.isFinite(created) && Number.isFinite(enabled)) {
      tournament.clauseEnableDate = new Date(tournament.initialDrawCompletedAt.getTime() + Math.max(0, enabled - created));
    }
    for (const participant of participants) participant.playingSince = tournament.initialDrawCompletedAt;
    tournament.initialDrawSummary = summary;
    tournament.initialDrawState = 'completed';
    tournament.status = 'active';
    await tx.flush();
    // Off-season (no date with open bids): the scheduler publishes it as soon as a date opens.
    const market = await replenishTournamentMarket(tx, tournament);
    return { alreadyStarted: false, tournamentId: entityId(tournament), summary, market };
  });
}
