import { startTournament } from '../../shared/services/tournamentStart.service.js';
import { gameError } from '../../shared/http/game-error.js';
import { LockMode, EntityManager } from '@mikro-orm/core';
import { lockTournament, reconcileOwnership, recordInitialBudget } from '../../shared/services/gameEconomy.service.js';
import { GameRuleError, entityId, money } from '../../shared/domain/game-rules.js';
import { RealPlayerLeagueValue } from '../RealPlayerLeagueValue/realPlayerLeagueValue.entity.js';
import { Request, Response, NextFunction } from 'express';
import { Tournament } from './tournament.entity.js';
import { orm } from '../../shared/db/orm.js';
import { Participant } from '../Participant/participant.entity.js';
import { Matchday } from '../Matchday/matchday.entity.js';
import { RealPlayer } from '../RealPlayer/realPlayer.entity.js';
import { League } from '../League/league.entity.js';
import { GameMatch } from '../GameMatch/gameMatch.entity.js';
import { ParticipantMatchdayPoints } from '../ParticipantMatchdayPoints/participantMatchdayPoints.entity.js';
import { MatchdayAutomationJob } from '../MatchdayAutomationJob/matchdayAutomationJob.entity.js';
import { TOURNAMENT_MODES, TOURNAMENT_STATUSES, isEnumValue } from '../../shared/domain-enums.js';
import { setupParticipantAfterJoin } from './tournament-participation.service.js';
import { serverNow } from '../../shared/time/serverClock.js';
import { getTeamIdsByLeague } from '../RealTeamLeagueParticipation/realTeamLeagueParticipation.service.js';
import { upsertRealPlayerLeagueTranslatedValue } from '../RealPlayerLeagueValue/realPlayerLeagueValue.service.js';
import { readScope } from '../../shared/security/game-access.js';
import { recalculateMatchdayPoints } from './services/matchdayPoints.service.js';
import { runLeagueMatchdayClosure } from '../../automation/matchdayAutomation.service.js';
import { LineupHistoryError } from '../../shared/domain/lineup-history.js';
import { leaguePriceLimits, translatePlayerPrice } from '../../shared/domain/player-prices.js';
import { findMatchdayBidDeadlines } from '../../shared/services/matchdayBidDeadline.service.js';
import { deleteTournament, handOverTournament, manageTournament, tournamentSettings } from '../../shared/services/tournamentManagement.service.js';
import { matchdaySummary } from './services/matchdaySummary.service.js';

const em = orm.em;
const idOfMatch = (value: any) => Number(value?.id ?? value);
const DEFAULT_INITIAL_BUDGET = 20_000_000;


function generateTournamentPublicCodeCandidate(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let token = '';

  for (let index = 0; index < 8; index += 1) {
    token += alphabet[Math.floor(Math.random() * alphabet.length)];
  }

  return `T-${token}`;
}

async function generateUniqueTournamentPublicCode(): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = generateTournamentPublicCodeCandidate();
    const existing = await em.findOne(Tournament, { publicCode: candidate });

    if (!existing) {
      return candidate;
    }
  }

  throw new Error('could not generate unique tournament public code');
}

function parseId(idParam: string | string[] | undefined) {
  const rawId = Array.isArray(idParam) ? idParam[0] : idParam;
  return Number.parseInt(rawId ?? '', 10);
}

function sanitizeTournamentInput(req: Request, res: Response, next: NextFunction) {
  req.body.sanitizeTournamentInput = {
    name: req.body.name,
    league: req.body.league ?? req.body.leagueId,
    sport: req.body.sport,
    sportId: req.body.sportId,
    competitionId: req.body.competitionId,
    initialBudget: req.body.initialBudget,
    squadSize: req.body.squadSize,
    status: req.body.status,
    clauseWaitDays: req.body.clauseWaitDays === undefined ? undefined : toInt(req.body.clauseWaitDays),
    allowSquadChangesDuringMatchday: req.body.allowSquadChangesDuringMatchday === undefined ? undefined : toBoolean(req.body.allowSquadChangesDuringMatchday),
    allowClauseExecutionDuringMatchday: req.body.allowClauseExecutionDuringMatchday === undefined ? undefined : toBoolean(req.body.allowClauseExecutionDuringMatchday),
    creatorUserId: req.body.creatorUserId,
  };

  Object.keys(req.body.sanitizeTournamentInput).forEach((key) => {
    if (req.body.sanitizeTournamentInput[key] === undefined) {
      delete req.body.sanitizeTournamentInput[key];
    }
  });
  next();
}

function toBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }

  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
  }

  return null;
}

function toInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

async function translateLeagueRealPlayersValues(leagueId: number, dataEm: EntityManager = em, onlyMissing = false): Promise<void> {
  const league = await dataEm.findOne(League, { id: leagueId });
  if (!league) {
    return;
  }

  const realTeamsIds = await getTeamIdsByLeague(dataEm as any, leagueId);

  if (realTeamsIds.length === 0) {
    return;
  }

  const realPlayers = await dataEm.find(RealPlayer, { realTeam: { $in: realTeamsIds } } as any);
  if (realPlayers.length === 0) {
    return;
  }

  const valuedPlayers = realPlayers.filter((player) => typeof player.value === 'number' && Number.isFinite(player.value));
  if (valuedPlayers.length === 0) {
    return;
  }

  const values = valuedPlayers.map((player) => Number(player.value));
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const { min, max } = leaguePriceLimits(league);

  for (const player of realPlayers) {
    if (onlyMissing && (await dataEm.findOne(RealPlayerLeagueValue, { realPlayer: player, league }))?.translatedValue != null) continue;
    const playerValue = typeof player.value === 'number' && Number.isFinite(player.value) ? Number(player.value) : null;

    if (playerValue === null) {
      await upsertRealPlayerLeagueTranslatedValue(dataEm as any, {
        realPlayer: player,
        league,
        translatedValue: null,
      });
      continue;
    }

    await upsertRealPlayerLeagueTranslatedValue(dataEm as any, {
      realPlayer: player,
      league,
      translatedValue: translatePlayerPrice(playerValue, minValue, maxValue, min, max),
    });
  }
}

async function findAll(req: Request, res: Response) {
  try {
    const userId = req.authUser!.type === 'SUPERADMIN'
      ? Number.parseInt(String(req.query.userId ?? ''), 10) : req.authUser!.id;
    const where = { $and: [readScope(req.authUser!, 'tournaments', req.query.tournamentId),
      // Retired tournaments stay listed (read-only) until the user hides them from their own list.
      Number.isFinite(userId) ? { participants: { user: userId, hiddenAt: null } } : {}] };
    const items = await em.find(Tournament, where, { populate: ['league'] });
    res.status(200).json({ message: 'found tournaments for user', data: items });
  } catch (error) { gameError(res, error); }
}

async function findOne(req: Request, res: Response) {
  try {
    const id = parseId(req.params.id);
    let item: Tournament | null = null;

    try {
      item = await em.findOneOrFail(Tournament, { id }, { populate: ['league'] });
    } catch {
      item = await em.findOneOrFail(Tournament, { id });
    }

    res.status(200).json({ message: 'found tournament', data: item });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function findOneByPublicCode(req: Request, res: Response) {
  try {
    const publicCode = typeof req.params.publicCode === 'string' ? req.params.publicCode.trim() : '';

    if (!publicCode) {
      res.status(400).json({ message: 'publicCode is required' });
      return;
    }

    let item: Tournament | null = null;

    try {
      item = await em.findOne(Tournament, { publicCode }, { populate: ['league'] });
    } catch {
      item = await em.findOne(Tournament, { publicCode });
    }

    if (!item) {
      res.status(404).json({ message: 'tournament not found by public code' });
      return;
    }

    res.status(200).json({ message: 'found tournament by public code', data: item });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function getMatchdayAutomationSchedule(req: Request, res: Response) {
  try {
    const leagueIdFilter = toInt(req.query?.leagueId);
    const tournaments = await em.find(Tournament, {
      ...readScope(req.authUser!, 'tournaments', req.query.tournamentId),
      ...(leagueIdFilter ? { league: { id: leagueIdFilter } } : {}),
    }, { populate: ['league'] });

    const leagueById = new Map<number, League>();
    for (const tournament of tournaments) {
      const league = tournament.league as League;
      const leagueId = Number(league?.id ?? 0);
      if (Number.isFinite(leagueId) && leagueId > 0) {
        leagueById.set(leagueId, league);
      }
    }

    const leagueIds = [...leagueById.keys()];
    if (leagueIds.length === 0) {
      res.status(200).json({ message: 'no leagues with tournaments found', data: [] });
      return;
    }

    const matchdays = await em.find(Matchday, { league: { $in: leagueIds } } as any, {
      populate: ['league'],
      orderBy: [{ league: 'asc' }, { season: 'desc' }, { matchdayNumber: 'asc' }],
    });

    const matchdayIds = matchdays
      .map((matchday) => Number(matchday.id ?? 0))
      .filter((id) => Number.isFinite(id) && id > 0);

    const jobs = matchdayIds.length > 0
      ? await em.find(MatchdayAutomationJob, {
        matchday: { $in: matchdayIds },
        step: { $in: ['matchday_closure', 'postponed_match_sum', 'postponed_recheck'] },
      } as any, {
        populate: ['matchday'],
        orderBy: [{ runAt: 'desc' }, { id: 'desc' }],
      })
      : [];

    const jobsByMatchday = jobs.reduce((acc, job) => {
      const matchdayId = Number((job.matchday as any)?.id ?? job.matchday ?? 0);
      if (!Number.isFinite(matchdayId) || matchdayId <= 0) {
        return acc;
      }

      const list = acc.get(matchdayId) ?? [];
      list.push(job);
      acc.set(matchdayId, list);
      return acc;
    }, new Map<number, MatchdayAutomationJob[]>());

    const pendingMatches = await em.find(GameMatch, { matchday: { $in: matchdayIds }, pendingRecovery: true }, { populate: ['matchday'] });
    const bidDeadlines = await findMatchdayBidDeadlines(em, matchdays.filter(date => !date.closureCompletedAt && date.status !== 'cancelled'));
    const rows = matchdays.map((matchday) => {
      const matchdayId = Number(matchday.id ?? 0);
      const jobsForMatchday = jobsByMatchday.get(matchdayId) ?? [];

      const latestClosure = jobsForMatchday.find((job) => job.step === 'matchday_closure');
      const latestCompletedClosure = jobsForMatchday.find((job) => job.step === 'matchday_closure' && job.status === 'completed');
      const latestCompletedPostponedSum = jobsForMatchday.find((job) => job.step === 'postponed_match_sum' && job.status === 'completed');

      return {
        leagueId: Number(matchday.league?.id ?? 0),
        leagueName: String((matchday.league as any)?.name ?? '-'),
        season: matchday.season,
        matchdayId,
        matchdayNumber: matchday.matchdayNumber,
        status: matchday.status,
        startDate: matchday.startDate,
        endDate: matchday.endDate,
        bidDeadline: bidDeadlines.get(matchdayId) ?? null,
        closureScheduledAt: matchday.autoUpdateAt ?? null,
        nextWorkerAttemptAt: latestClosure?.status === 'pending' ? latestClosure.runAt : null,
        closureCompletedAt: matchday.closureCompletedAt ?? null,
        closureLastError: latestClosure?.lastError ?? null,
        pendingMatches: pendingMatches.filter(m => m.matchday.id === matchdayId).map(m => ({
          id: m.id, homeTeam: m.homeTeam, awayTeam: m.awayTeam, status: m.status,
          originalStart: m.pendingOriginalStart, startDateTime: m.startDateTime,
          recoveryScheduledAt: jobsForMatchday.find(j => j.step === 'postponed_match_sum' && idOfMatch(j.gameMatch) === m.id && j.status === 'pending' && (!j.payload?.kickoff || j.payload.kickoff === m.startDateTime.toISOString()))?.runAt ?? null,
        })),
        nextPostponedCheckAt: jobsForMatchday.find(j => j.step === 'postponed_recheck' && j.status === 'pending')?.runAt ?? null,
        closureJobStatus: latestClosure?.status ?? null,
        pointsAndMarketUpdatedAt: latestCompletedClosure?.finishedAt ?? null,
        latestPostponedPointsUpdateAt: latestCompletedPostponedSum?.finishedAt ?? null,
      };
    });

    res.status(200).json({
      message: 'matchday automation schedule',
      data: rows,
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function add(req: Request, res: Response) {
  try {
    const {
      creatorUserId,
      league: rawLeagueId,
      ...tournamentInput
    } = req.body.sanitizeTournamentInput;

    if (!creatorUserId) {
      res.status(400).json({ message: 'creatorUserId is required to create tournament participant' });
      return;
    }

    // The lifecycle status is server-controlled: new tournaments are active (in the lobby until started).
    // Only a superadmin may create one with another explicit status.
    if (req.authUser?.type !== 'SUPERADMIN' || tournamentInput.status === undefined) tournamentInput.status = 'active';
    if (!isEnumValue(TOURNAMENT_STATUSES, tournamentInput.status)) {
      res.status(400).json({ message: `status must be one of: ${TOURNAMENT_STATUSES.join(', ')}` });
      return;
    }

    const requestedBudget = Number(tournamentInput.initialBudget);
    tournamentInput.initialBudget = Number.isFinite(requestedBudget) && requestedBudget > 0
      ? requestedBudget
      : DEFAULT_INITIAL_BUDGET;

    const currentServerNow = serverNow();
    const parsedClauseWaitDays = Number.parseInt(String((tournamentInput as any).clauseWaitDays ?? ''), 10);
    const clauseWaitDays = Number.isFinite(parsedClauseWaitDays) && parsedClauseWaitDays >= 0 ? parsedClauseWaitDays : 14;

    const computedClauseEnableDate = new Date(currentServerNow);
    computedClauseEnableDate.setDate(computedClauseEnableDate.getDate() + clauseWaitDays);

    tournamentInput.creationDate = currentServerNow;
    tournamentInput.clauseEnableDate = computedClauseEnableDate;
    tournamentInput.allowSquadChangesDuringMatchday = Boolean((tournamentInput as any).allowSquadChangesDuringMatchday);
    tournamentInput.allowClauseExecutionDuringMatchday = Boolean((tournamentInput as any).allowClauseExecutionDuringMatchday);

    delete (tournamentInput as any).clauseWaitDays;

    const localLeagueId = toInt(rawLeagueId);

    if (localLeagueId === null) {
      res.status(400).json({ message: 'league is required and must be a local league id' });
      return;
    }

    const league = await em.findOne(League, { id: localLeagueId });

    if (!league) {
      res.status(400).json({ message: 'selected league does not exist locally. Use superadmin sync first.' });
      return;
    }

    const publicCode = await generateUniqueTournamentPublicCode();

    tournamentInput.initialBudget = money(tournamentInput.initialBudget);
    tournamentInput.squadSize = 16;
    const item = await orm.em.fork().transactional(async tx => {
      await tx.findOneOrFail(League, { id: league.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      const game = tx.create(Tournament, { ...tournamentInput, transferMode: 'immediate', registrationOpen: true,
        ...tournamentSettings(req.body), league, publicCode, creatorUserId, initialDrawState: 'waiting',
        // Chosen once at creation: 'draft' picks squads by turns and admits nobody after the start.
        mode: isEnumValue(TOURNAMENT_MODES, req.body.mode) ? req.body.mode : 'standard' });
      const creator = tx.create(Participant, { user: creatorUserId, tournament: game, bankBudget: game.initialBudget, reservedMoney: 0,
        availableMoney: game.initialBudget, totalScore: 0, joinDate: new Date(), createdAt: new Date(), updatedAt: new Date() });
      await translateLeagueRealPlayersValues(league.id!, tx, true);
      await setupParticipantAfterJoin(game, creator, tx);
      await tx.flush(); await reconcileOwnership(tx, game, 'initial_assignment'); await recordInitialBudget(tx, creator); await tx.flush();
      return game;
    });

    res.status(201).json({
      message: 'tournament created',
      data: item,
    });
  } catch (error) { gameError(res, error); }
}


async function start(req: Request, res: Response) {
  try {
    const result = await startTournament(orm.em.fork(), Number(req.params.id), req.authUser!);
    res.status(200).json({ message: result.alreadyStarted ? 'tournament already started' : 'tournament started', data: result });
  } catch (error) { gameError(res, error); }
}





async function sumEndOfMatchdayPoints(req: Request, res: Response) {
  try {
    const leagueId = toInt(req.body?.leagueId);
    const matchdayNumber = toInt(req.body?.matchdayNumber ?? req.body?.nroFecha);
    const matchId = toInt(req.body?.gameMatchId ?? req.body?.matchId ?? req.body?.idMatch);
    const season = typeof req.body?.season === 'string' && req.body.season.trim().length > 0
      ? req.body.season.trim()
      : null;

    if (leagueId === null || matchdayNumber === null) {
      res.status(400).json({ message: 'leagueId and matchdayNumber (or nroFecha) are required numbers' });
      return;
    }

    const league = await em.findOne(League, { id: leagueId });
    if (!league) {
      res.status(404).json({ message: 'league not found' });
      return;
    }

    const matchdayWhere = season
      ? { league, matchdayNumber, season }
      : { league, matchdayNumber };
    const matchday = await em.findOne(Matchday, matchdayWhere as any, season ? undefined : { orderBy: { startDate: 'desc' } as any });
    if (!matchday) {
      const seasonHint = season ? ` and season=${season}` : '';
      res.status(404).json({ message: `matchday not found for league and matchdayNumber${seasonHint}` });
      return;
    }

    const selectedMatch = matchId !== null
      ? await em.findOne(GameMatch, { id: matchId, matchday })
      : null;

    if (matchId !== null && !selectedMatch) {
      res.status(404).json({ message: 'match not found for the selected league/matchday' });
      return;
    }

    // A postponed correction rebuilds this date from all persisted performances;
    // it must neither replace other matches' contributions nor consult today's squad.
    const report = await em.fork().transactional((tx) => recalculateMatchdayPoints(tx, league, matchday));
    const data = await describeMatchdayPoints(league, matchday, report);
    res.status(200).json({ message: data.warnings.length ? 'points recalculated with warnings' : 'end of matchday points recalculated', data });
  } catch (error: any) {
    if (error instanceof LineupHistoryError) {
      const early = /before its date\/match starts/.test(error.message);
      res.status(409).json({
        message: early ? 'La fecha todavía no empezó: no hay alineaciones congeladas para puntuar.' : error.message,
        code: 'LINEUP_HISTORY_UNAVAILABLE',
      });
      return;
    }
    res.status(500).json({ message: error.message });
  }
}

/** Human report of a recalculation: who scored, who could not and why, and what is still missing. */
async function describeMatchdayPoints(league: League, matchday: Matchday, report: Awaited<ReturnType<typeof recalculateMatchdayPoints>>) {
  const fork = em.fork();
  const matches = await fork.find(GameMatch, { matchday });
  const notFinal = matches.filter(match => match.status !== 'finalizado' && match.status !== 'cancelled');
  const tournaments = await fork.find(Tournament, { id: { $in: [...new Set(report.participants.map(row => row.tournamentId))] } });
  const participants = report.participants.length
    ? await fork.find(Participant, { id: { $in: report.participants.map(row => row.participantId) } }, { populate: ['user'] }) : [];
  const nameOf = new Map(participants.map(participant => [participant.id!, (participant.user as any)?.username ?? `Participante ${participant.id}`]));
  const withoutLineup = report.participants.filter(row => !row.hadLineup);
  const warnings: string[] = [];
  if (!report.performances) {
    warnings.push('La fecha no tiene notas guardadas: ejecutá "Actualizar resultados jugados" y después "Recuperar notas de una fecha". Todos suman 0.');
  }
  if (notFinal.length) {
    warnings.push(`${notFinal.length} de ${matches.length} partido(s) de la fecha no figuran como finalizados; sus notas no están incluidas.`);
  }
  if (withoutLineup.length) {
    warnings.push(`${withoutLineup.length} participante(s) no tenían plantel cuando empezó la fecha (el torneo arrancó o se unieron después): suman 0 en esta fecha, como indica el reglamento.`);
  }
  return {
    leagueId: league.id, matchdayId: matchday.id, matchdayNumber: matchday.matchdayNumber, season: matchday.season,
    closed: Boolean(matchday.closureCompletedAt),
    matches: matches.length, finalMatches: matches.filter(match => match.status === 'finalizado').length,
    ratings: report.performances, processedParticipants: report.processedParticipants, upsertedBreakdowns: report.upsertedBreakdowns,
    warnings,
    tournaments: tournaments.map(tournament => ({
      tournamentId: tournament.id, name: tournament.name,
      standings: report.participants.filter(row => row.tournamentId === tournament.id)
        .sort((left, right) => right.points - left.points)
        .map(row => ({ participant: nameOf.get(row.participantId), participantId: row.participantId, points: row.points,
          totalScore: row.totalScore, scoredPlayers: row.scoredPlayers, hadLineup: row.hadLineup })),
    })),
  };
}

async function settleMarketAndRefreshByLeague(req: Request, res: Response) {
  try {
    const leagueId = toInt(req.body?.leagueId);
    const matchdayNumber = toInt(req.body?.matchdayNumber ?? req.body?.nroFecha);
    if (!leagueId || !matchdayNumber || !req.body?.season) {
      res.status(400).json({ message: 'leagueId, matchdayNumber and season are required' }); return;
    }
    const date = await em.findOne(Matchday, { league: leagueId, matchdayNumber, season: String(req.body.season) });
    if (!date) { res.status(404).json({ message: 'No existe esa fecha para la liga y temporada indicadas.' }); return; }
    const result = await runLeagueMatchdayClosure(date.id!);
    const when = result.retryAt ? new Date(result.retryAt).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' }) : '';
    const message = result.alreadyCompleted
      ? 'La fecha ya estaba cerrada: no se volvió a liquidar ni a pagar premios. Para recalcular puntos usá "Suma puntos de fin de fecha".'
      : result.completed ? 'Cierre completo ejecutado: resultados, notas, precios, pujas, puntos, mercado siguiente y premios.'
        : result.reason === 'too_early' ? `Todavía no se puede cerrar: el cierre se habilita 5 h después del último partido (${when}).`
          : result.reason === 'match_in_progress' ? `Hay partidos en juego: el cierre se reintenta a las ${when}.`
            : result.reason === 'no_matches' ? 'La fecha no tiene partidos cargados.'
              : `El horario de algún partido cambió: el cierre quedó para ${when}.`;
    res.status(result.completed ? 200 : 202).json({ message, data: result });
  } catch (error: any) { res.status(500).json({ message: error.message }); }
}

async function update(req: Request, res: Response) {
  try {
    const id = parseId(req.params.id);
    const { clauseWaitDays, sportId, competitionId, ...input } = req.body.sanitizeTournamentInput;
    const settings = tournamentSettings(req.body);
    if (input.status !== undefined && !isEnumValue(TOURNAMENT_STATUSES, input.status)) throw new GameRuleError('Estado de torneo inválido.', 400);
    const itemToUpdate = await orm.em.fork().transactional(async tx => {
      const tournament = await lockTournament(tx, id);
      if (input.league !== undefined && entityId(input.league) !== entityId(tournament.league)) {
        throw new GameRuleError('La liga de un torneo existente no se puede cambiar.');
      }
      if (settings.transferMode !== undefined && tournament.initialDrawState !== 'waiting' && settings.transferMode !== tournament.transferMode) {
        throw new GameRuleError('La modalidad de transferencias se puede cambiar hasta el arranque.');
      }
      if (settings.participantLimit != null && (await tx.find(Participant, { tournament, retiredAt: null })).length > settings.participantLimit) {
        throw new GameRuleError('El cupo no puede ser menor al número de participantes activos.');
      }
      // Waiting days count from the start (draw); a tournament still in the lobby recalculates them on start.
      const clauseBase = tournament.initialDrawCompletedAt ?? tournament.creationDate;
      if (clauseWaitDays != null) input.clauseEnableDate = new Date(new Date(clauseBase).getTime() + Math.max(0, clauseWaitDays) * 86_400_000);
      return tx.assign(tournament, { ...input, ...settings });
    });
    res.status(200).json({ message: 'tournament updated', data: itemToUpdate });
  } catch (error) { gameError(res, error); }
}

async function remove(req: Request, res: Response) {
  try {
    await deleteTournament(orm.em.fork(), parseId(req.params.id), req.authUser!);
    res.status(200).json({ message: 'tournament deleted' });
  } catch (error) { gameError(res, error); }
}

async function organizerSettings(req: Request, res: Response) {
  try {
    const data = await manageTournament(orm.em.fork(), parseId(req.params.id), req.body, req.authUser!);
    res.json({ data });
  } catch (error) { gameError(res, error); }
}

async function changeOrganizer(req: Request, res: Response) {
  try {
    const data = await handOverTournament(orm.em.fork(), parseId(req.params.id), Number(req.body.participantId), req.authUser!);
    res.json({ data });
  } catch (error) { gameError(res, error); }
}

export async function summary(req: Request, res: Response) {
  try {
    const tournament = await em.findOneOrFail(Tournament, { id: parseId(req.params.id), ...readScope(req.authUser!, 'tournaments') });
    const data = await matchdaySummary(em, tournament, parseId(req.params.matchdayId));
    res.json({ data });
  } catch (error) { gameError(res, error); }
}

export { sanitizeTournamentInput, findAll, findOne, findOneByPublicCode, getMatchdayAutomationSchedule, add, update, remove, start, organizerSettings, changeOrganizer, sumEndOfMatchdayPoints, settleMarketAndRefreshByLeague, translateLeagueRealPlayersValues };
