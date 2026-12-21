import { PLAYING_DRAW_STATES } from '../shared/domain-enums.js';
import { evolveLeaguePrices } from '../shared/services/playerPrices.service.js';
import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import { orm } from '../shared/db/orm.js';
import { Tournament } from '../Entities/Tournament/tournament.entity.js';
import { Participant } from '../Entities/Participant/participant.entity.js';
import { Matchday } from '../Entities/Matchday/matchday.entity.js';
import { MatchdayAutomationJob, type MatchdayAutomationJobStep } from '../Entities/MatchdayAutomationJob/matchdayAutomationJob.entity.js';
import { GameMatch } from '../Entities/GameMatch/gameMatch.entity.js';
import { League } from '../Entities/League/league.entity.js';
import { fetchMatchRatingsForAutomation, syncPlayedMatchesResultsForCompetition } from '../Entities/ExternalApi/externalApi.controler.js';
import { captureDueLineups } from '../shared/services/historicalLineup.service.js';
import { recalculateMatchdayPoints } from '../Entities/Tournament/services/matchdayPoints.service.js';
import { adjustMatchdayRewards, commitLeagueClosure } from './leagueClosure.service.js';
import { closureTime, hoursAfter } from './closure-policy.js';
import { ensureLeagueMarkets } from '../shared/services/marketReplenishment.service.js';

let schedulerStarted = false;
let processing = false;
let seeding = false;

export interface SchedulerRunInfo { startedAt: string | null; finishedAt: string | null; error: string | null }
export interface ProcessSummary { claimed: number; completed: number; rescheduled: number; failed: number }
/** In-memory state of this process. The jobs themselves are persisted in MatchdayAutomationJob. */
const runtime = {
  // A pause lasts until it is lifted or the server restarts (MATCHDAY_AUTOMATION_ENABLED disables it permanently).
  paused: false,
  pausedAt: null as string | null,
  startedAt: null as string | null,
  lastSeed: { startedAt: null, finishedAt: null, error: null } as SchedulerRunInfo,
  lastProcess: { startedAt: null, finishedAt: null, error: null } as SchedulerRunInfo & { summary?: ProcessSummary },
};
const nowIso = () => new Date().toISOString();
const enabled = (process.env.MATCHDAY_AUTOMATION_ENABLED ?? 'true').toLowerCase() !== 'false';
const seedIntervalMs = Math.max(60_000, Number(process.env.MATCHDAY_AUTOMATION_SEED_INTERVAL_MS) || 600_000);
const processIntervalMs = Math.max(10_000, Number(process.env.MATCHDAY_AUTOMATION_PROCESS_INTERVAL_MS) || 60_000);
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
// Failed closures/recoveries retry slowly to save provider quota; local contention retries soon.
const errorRetryHours = Math.max(1, Number(process.env.MATCHDAY_AUTOMATION_ERROR_RETRY_HOURS) || 8);
const timingPolicy = 'kickoff-plus-5h-v2';
const idOf = (v: any): number => Number(v?.id ?? v);

async function ensureJob(league: League, matchday: Matchday, step: MatchdayAutomationJobStep, runAt: Date, key: string, match?: GameMatch) {
  const em = orm.em.fork();
  const existing = await em.findOne(MatchdayAutomationJob, { idempotencyKey: key });
  const payload = { timingPolicy, plannedAt: runAt.toISOString(), ...(match ? { kickoff: match.startDateTime.toISOString() } : {}) };
  if (existing) {
    // Upgrade old schedules and follow fixture edits, without erasing a four-hour live-game retry.
    if (step === 'matchday_closure' && ['pending', 'failed'].includes(existing.status)
      && (existing.payload?.timingPolicy !== timingPolicy || existing.payload?.plannedAt !== payload.plannedAt)) {
      await em.nativeUpdate(MatchdayAutomationJob, { id: existing.id, status: existing.status }, { status: 'pending', runAt, payload });
    }
    return;
  }
  em.create(MatchdayAutomationJob, { league, matchday, gameMatch: match ?? null, step, runAt,
    idempotencyKey: key, status: 'pending', attempts: 0, createdAt: new Date(), updatedAt: new Date(),
    payload });
  try { await em.flush(); }
  catch (error) {
    // Two workers may seed simultaneously; the unique key decides the winner.
    if (!await orm.em.fork().findOne(MatchdayAutomationJob, { idempotencyKey: key })) throw error;
  }
}

/** The persistent flag survives a change from postponed back to scheduled/finalizado. */
async function trackPending(leagueId: number, classifyDateId?: number) {
  const em = orm.em.fork();
  // Only rows that can change state here: postponed, already pending, or the date being classified.
  const matches = await em.find(GameMatch, { league: leagueId, $or: [
    { status: 'postponed' }, { pendingRecovery: true }, ...(classifyDateId ? [{ matchday: classifyDateId }] : []),
  ] }, { populate: ['matchday', 'league'] });
  const now = new Date();
  for (const match of matches) {
    const unplayed = match.status === 'postponed' || (match.matchday.id === classifyDateId && match.status === 'scheduled'
      && hoursAfter(match.startDateTime, 5) <= now);
    if (unplayed && !match.pendingRecovery && !match.recoveryCompletedAt) {
      match.pendingRecovery = true; match.pendingOriginalStart = new Date(match.startDateTime);
    }
  }
  await em.flush();
  for (const match of matches) {
    if (!match.pendingRecovery || match.status === 'cancelled' || match.status === 'postponed') continue;
    if (match.matchday.closureSummary?.skipped) continue; // date played before any tournament existed
    const rescheduled = match.pendingOriginalStart && match.startDateTime.getTime() !== match.pendingOriginalStart.getTime();
    if (rescheduled || ['finalizado', 'in_progress'].includes(match.status)) {
      await ensureJob(match.league, match.matchday, 'postponed_match_sum', hoursAfter(match.startDateTime, 5),
        'recovery:' + match.id + ':' + match.startDateTime.getTime(), match);
    }
  }
}

async function synchronize(competitionId: number, ids: number[]) {
  if (!ids.length) return;
  const result = await syncPlayedMatchesResultsForCompetition(competitionId, ids);
  if (result.errors.length || result.missingPayloadData) {
    throw new Error('Match status incomplete: ' + result.errors.map(e => e.message).join('; ') + '; missing=' + result.missingPayloadData);
  }
}

/** Started automatically by app.ts; the administrator endpoint uses the same kickoff-based gate. */
export async function runLeagueMatchdayClosure(matchdayId: number): Promise<{ completed: boolean; alreadyCompleted?: boolean; retryAt?: Date; reason?: string; data?: unknown }> {
  let em = orm.em.fork();
  let date = await em.findOneOrFail(Matchday, { id: matchdayId }, { populate: ['league'] });
  if (date.closureCompletedAt) return { completed: true, alreadyCompleted: true, data: { closedAt: date.closureCompletedAt, ...(date.closureSummary ?? {}) } };
  if (!date.league.idEnApi) throw new Error('League has no external competition id');
  // Local scheduling uses no external requests, including when someone presses the admin button early.
  await trackPending(idOf(date.league));
  const initial = await em.find(GameMatch, { matchday: date });
  const plannedAt = closureTime(initial);
  if (!plannedAt) return { completed: false, retryAt: hoursAfter(new Date(), 4), reason: 'no_matches' };
  const nextAttemptAt = date.autoUpdateAt && date.autoUpdateAt > plannedAt ? date.autoUpdateAt : plannedAt;
  if (nextAttemptAt > new Date()) return { completed: false, retryAt: nextAttemptAt, reason: 'too_early' };
  const matches = await em.find(GameMatch, { league: date.league,
    $or: [{ matchday: date }, { pendingRecovery: true }], status: { $ne: 'cancelled' },
  });
  await synchronize(date.league.idEnApi, matches.map(m => m.id!));
  await trackPending(idOf(date.league), date.id!);
  em = orm.em.fork();
  date = await em.findOneOrFail(Matchday, { id: matchdayId }, { populate: ['league'] });
  const current = await em.find(GameMatch, { matchday: date });
  const due = closureTime(current);
  // The one scheduled status request may reveal a changed kickoff or a game still in progress.
  const retryAt = current.some(m => m.status === 'in_progress') ? hoursAfter(new Date(), 4)
    : due && due > new Date() ? due : null;
  date.autoUpdateAt = retryAt ?? due;
  await em.flush();
  if (retryAt) return { completed: false, retryAt, reason: current.some(m => m.status === 'in_progress') ? 'match_in_progress' : 'kickoff_changed' };
  // 1. Fetch every played player's rating in this round. Partial failures prevent economic effects.
  await fetchMatchRatingsForAutomation(date.league.idEnApi!, current.filter(m => m.status === 'finalizado').map(m => m.id!));
  await evolveLeaguePrices(orm.em.fork(), idOf(date.league));
  // 2 -> 3 -> 4 -> 5, committed atomically with a durable completion marker.
  const data = await commitLeagueClosure(orm.em.fork(), date.id!);
  return { completed: true, data };
}

async function recoverMatch(job: MatchdayAutomationJob): Promise<Date | null> {
  let em = orm.em.fork();
  let match = await em.findOneOrFail(GameMatch, { id: idOf(job.gameMatch) }, { populate: ['league', 'matchday'] });
  if (!match.pendingRecovery || match.recoveryCompletedAt || match.status === 'cancelled' || match.matchday.closureSummary?.skipped) return null;
  const plannedAt = hoursAfter(match.startDateTime, 5);
  if (plannedAt > new Date()) return plannedAt;
  await synchronize(match.league.idEnApi!, [match.id!]);
  await trackPending(idOf(match.league));
  em = orm.em.fork();
  match = await em.findOneOrFail(GameMatch, { id: match.id }, { populate: ['league', 'matchday'] });
  // A new kickoff creates a different durable job. The old schedule must not fetch ratings early.
  if (job.payload?.kickoff && match.startDateTime.toISOString() !== job.payload.kickoff) return null;
  const due = hoursAfter(match.startDateTime, 5);
  if (due > new Date()) return due;
  if (match.status !== 'finalizado') return hoursAfter(new Date(), 4);
  await fetchMatchRatingsForAutomation(match.league.idEnApi!, [match.id!]);
  await evolveLeaguePrices(orm.em.fork(), idOf(match.league));
  await em.transactional(async tx => {
    await tx.findOneOrFail(League, { id: idOf(match.league) }, { lockMode: LockMode.PESSIMISTIC_WRITE });
    const fresh = await tx.findOneOrFail(GameMatch, { id: match.id }, { populate: ['matchday', 'league'], lockMode: LockMode.PESSIMISTIC_WRITE });
    if (fresh.recoveryCompletedAt) return;
    // Whole-round rebuild preserves other matches and updates only historical contributions.
    await recalculateMatchdayPoints(tx, fresh.league, fresh.matchday);
    // Prizes already paid are never repeated: only climbers receive the difference (bonus).
    await adjustMatchdayRewards(tx, fresh.league, fresh.matchday, `match-${fresh.id}`);
    fresh.pendingRecovery = false; fresh.recoveryCompletedAt = new Date();
    await tx.flush();
  });
  return null;
}

export async function seedMatchdayJobs(options: { force?: boolean } = {}): Promise<boolean> {
  if (seeding || (!options.force && (!enabled || runtime.paused))) return false;
  seeding = true;
  runtime.lastSeed = { startedAt: nowIso(), finishedAt: null, error: null };
  try {
    const em = orm.em.fork();
    const tournaments = await em.find(Tournament, { initialDrawState: { $in: [...PLAYING_DRAW_STATES] } }, { populate: ['league'] });
    const members = tournaments.length ? await em.find(Participant, { tournament: { $in: tournaments.map(t => t.id!) }, retiredAt: null }) : [];
    const activeTournamentIds = new Set(members.map(p => idOf(p.tournament)));
    const active = tournaments.filter(t => activeTournamentIds.has(t.id!));
    const leagues = new Map(active.map(t => [idOf(t.league), t.league]));
    // Dates that finished before the first tournament of the league started affect nobody: they are marked
    // closed without provider calls, points, markets or prizes.
    const firstStartByLeague = new Map<number, number>();
    for (const t of active) {
      const start = new Date((t.initialDrawCompletedAt ?? t.creationDate) as any).getTime();
      if (!Number.isFinite(start)) { firstStartByLeague.set(idOf(t.league), -Infinity); continue; }
      firstStartByLeague.set(idOf(t.league), Math.min(firstStartByLeague.get(idOf(t.league)) ?? Infinity, start));
    }
    for (const league of leagues.values()) {
      await trackPending(league.id!);
      const firstStart = firstStartByLeague.get(league.id!) ?? -Infinity;
      const dates = await em.find(Matchday, { league, closureCompletedAt: null, status: { $ne: 'cancelled' } }, { orderBy: [{ season: 'asc' }, { matchdayNumber: 'asc' }] });
      for (const date of dates) {
        const matches = await em.find(GameMatch, { matchday: date });
        if (!matches.length) continue;
        const plannedAt = closureTime(matches)!;
        if (plannedAt.getTime() < firstStart) {
          date.closureCompletedAt = new Date(); date.status = 'completed'; date.autoUpdateAt = null;
          date.closureSummary = { skipped: 'before_first_tournament', firstTournamentStart: new Date(firstStart).toISOString() };
          continue;
        }
        await ensureJob(league, date, 'matchday_closure', plannedAt, 'closure:' + league.id + ':' + date.id);
        const job = await orm.em.fork().findOne(MatchdayAutomationJob, { idempotencyKey: 'closure:' + league.id + ':' + date.id });
        date.autoUpdateAt = job?.runAt ?? plannedAt;
      }
      await em.flush();
      // Tournaments started without an open date (off-season) get their market as soon as one opens.
      await ensureLeagueMarkets(league.id!);
    }
  } catch (error: any) {
    runtime.lastSeed.error = String(error?.message ?? error);
    console.error('[matchday-automation][seed]', error?.message ?? error);
  } finally {
    runtime.lastSeed.finishedAt = nowIso();
    seeding = false;
  }
  return true;
}

type JobOutcome = 'completed' | 'rescheduled' | 'failed' | 'not_claimed';

/** Claims one job with a lease (so two workers never run it twice) and executes it. */
async function claimAndRunJob(job: MatchdayAutomationJob): Promise<JobOutcome> {
  const token = randomUUID();
  const claimed = await orm.em.fork().nativeUpdate(MatchdayAutomationJob, { id: job.id, status: job.status, runAt: { $lte: new Date() } }, {
    status: 'running', leaseToken: token, leaseUntil: later(5), startedAt: new Date(), attempts: Number(job.attempts) + 1, lastError: null,
  });
  if (!claimed) return 'not_claimed';
  const owned = { id: job.id, status: 'running' as const, leaseToken: token };
  const heartbeat = setInterval(() => { void orm.em.fork().nativeUpdate(MatchdayAutomationJob, owned, { leaseUntil: later(5) }).catch(console.error); }, 30_000);
  try {
    let retryAt: Date | null = null;
    if (job.step === 'matchday_closure') {
      const result = await runLeagueMatchdayClosure(idOf(job.matchday));
      if (!result.completed) retryAt = result.retryAt ?? later(30);
    } else if (job.step === 'postponed_match_sum') retryAt = await recoverMatch(job);
    // Legacy daily rechecks complete without API calls. Unknown postponements are checked at league closures.

    await orm.em.fork().nativeUpdate(MatchdayAutomationJob, owned, {
      status: retryAt ? 'pending' : 'completed', runAt: retryAt ?? job.runAt,
      finishedAt: retryAt ? null : new Date(), leaseUntil: null, leaseToken: null,
    });
    return retryAt ? 'rescheduled' : 'completed';
  } catch (error: any) {
    const message = String(error?.message ?? error).slice(0, 4000);
    const rateLimited = /429|rate.?limit|quota|too.?many/i.test(message);
    const localBusy = /process busy/i.test(message);
    await orm.em.fork().nativeUpdate(MatchdayAutomationJob, owned, { status: 'pending',
      runAt: rateLimited ? hoursAfter(new Date(), 24) : localBusy ? later(5) : hoursAfter(new Date(), errorRetryHours),
      lastError: message, leaseUntil: null, leaseToken: null });
    console.error('[matchday-automation][job=' + job.id + ']', message);
    return 'failed';
  } finally { clearInterval(heartbeat); }
}

export async function processDueMatchdayJobs(options: { force?: boolean } = {}): Promise<ProcessSummary | null> {
  if (processing || (!options.force && (!enabled || runtime.paused))) return null;
  processing = true;
  const summary: ProcessSummary = { claimed: 0, completed: 0, rescheduled: 0, failed: 0 };
  runtime.lastProcess = { startedAt: nowIso(), finishedAt: null, error: null };
  try {
    const em = orm.em.fork();
    const now = new Date();
    await captureDueLineups(em, now);
    // Crashed processes leave an expiring lease, never a job stuck in running forever.
    await em.nativeUpdate(MatchdayAutomationJob, { status: 'running', $or: [{ leaseUntil: { $lte: now } }, { leaseUntil: null }] }, { status: 'pending', leaseToken: null });
    const jobs = await em.find(MatchdayAutomationJob, { status: { $in: ['pending', 'failed'] }, runAt: { $lte: now } }, {
      populate: ['league', 'matchday', 'gameMatch'], orderBy: [{ runAt: 'asc' }, { id: 'asc' }], limit: 20,
    });
    for (const job of jobs) {
      const outcome = await claimAndRunJob(job);
      if (outcome === 'not_claimed') continue;
      summary.claimed++; summary[outcome]++;
    }
  } catch (error: any) {
    runtime.lastProcess.error = String(error?.message ?? error);
    console.error('[matchday-automation][process]', error?.message ?? error);
  } finally {
    runtime.lastProcess.finishedAt = nowIso();
    runtime.lastProcess.summary = summary;
    processing = false;
  }
  return summary;
}

// ------------------------------------------------------------------ administration (superadmin)

export class SchedulerAdminError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function getSchedulerRuntime() {
  return {
    enabled, started: schedulerStarted, paused: runtime.paused, pausedAt: runtime.pausedAt, startedAt: runtime.startedAt,
    seeding, processing, seedIntervalMs, processIntervalMs, errorRetryHours, timingPolicy,
    lastSeed: runtime.lastSeed, lastProcess: runtime.lastProcess, serverTime: nowIso(),
  };
}

export function setSchedulerPaused(paused: boolean) {
  runtime.paused = paused;
  runtime.pausedAt = paused ? nowIso() : null;
  console.log(`[matchday-automation] scheduler ${paused ? 'paused' : 'resumed'} by superadmin`);
  return getSchedulerRuntime();
}

/** Runs one job immediately, even while the scheduler is paused. Completed or cancelled jobs are not re-run. */
export async function runAutomationJobNow(jobId: number) {
  if (processing) throw new SchedulerAdminError(409, 'El scheduler está procesando trabajos; reintentá en unos segundos.');
  const em = orm.em.fork();
  const job = await em.findOne(MatchdayAutomationJob, { id: jobId }, { populate: ['league', 'matchday', 'gameMatch'] });
  if (!job) throw new SchedulerAdminError(404, 'Trabajo inexistente');
  if (!['pending', 'failed'].includes(job.status)) throw new SchedulerAdminError(409, `No se puede ejecutar un trabajo en estado ${job.status}`);
  const now = new Date();
  await em.nativeUpdate(MatchdayAutomationJob, { id: job.id, status: job.status }, { runAt: now });
  job.runAt = now;
  processing = true;
  try {
    const outcome = await claimAndRunJob(job);
    if (outcome === 'not_claimed') throw new SchedulerAdminError(409, 'Otro proceso tomó este trabajo.');
    return { outcome, job: await orm.em.fork().findOne(MatchdayAutomationJob, { id: jobId }) };
  } finally { processing = false; }
}

/** Moves the next attempt. A closure postponed beyond its planned time still re-checks the matches before settling. */
export async function rescheduleAutomationJob(jobId: number, runAt: Date) {
  if (!(runAt instanceof Date) || Number.isNaN(runAt.getTime())) throw new SchedulerAdminError(400, 'Fecha inválida');
  const em = orm.em.fork();
  const job = await em.findOne(MatchdayAutomationJob, { id: jobId });
  if (!job) throw new SchedulerAdminError(404, 'Trabajo inexistente');
  if (!['pending', 'failed'].includes(job.status)) throw new SchedulerAdminError(409, `No se puede reprogramar un trabajo en estado ${job.status}`);
  job.runAt = runAt;
  job.payload = { ...(job.payload ?? {}), manualRunAt: runAt.toISOString() };
  await em.flush();
  return job;
}

/** Cancelled jobs are skipped by the processor and preserved by seeding until they are reactivated. */
export async function setAutomationJobCancelled(jobId: number, cancelled: boolean) {
  const em = orm.em.fork();
  const job = await em.findOne(MatchdayAutomationJob, { id: jobId });
  if (!job) throw new SchedulerAdminError(404, 'Trabajo inexistente');
  if (cancelled) {
    if (!['pending', 'failed'].includes(job.status)) throw new SchedulerAdminError(409, `No se puede cancelar un trabajo en estado ${job.status}`);
    job.status = 'cancelled';
  } else {
    if (job.status !== 'cancelled') throw new SchedulerAdminError(409, 'Solo se reactivan trabajos cancelados');
    job.status = 'pending';
  }
  job.leaseToken = null; job.leaseUntil = null;
  await em.flush();
  return job;
}

export function startMatchdayAutomationScheduler() {
  if (schedulerStarted || !enabled) return;
  schedulerStarted = true;
  runtime.startedAt = nowIso();
  console.log('[matchday-automation] persistent scheduler started');
  void seedMatchdayJobs().then(() => processDueMatchdayJobs());
  setInterval(() => { void seedMatchdayJobs(); }, seedIntervalMs);
  setInterval(() => { void processDueMatchdayJobs(); }, processIntervalMs);
}
