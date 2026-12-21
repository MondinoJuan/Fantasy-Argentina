import type { Request, Response } from 'express';
import { orm } from '../shared/db/orm.js';
import { PLAYING_DRAW_STATES } from '../shared/domain-enums.js';
import { MatchdayAutomationJob } from '../Entities/MatchdayAutomationJob/matchdayAutomationJob.entity.js';
import { Tournament } from '../Entities/Tournament/tournament.entity.js';
import { ensureLeagueMarkets } from '../shared/services/marketReplenishment.service.js';
import {
  SchedulerAdminError, getSchedulerRuntime, processDueMatchdayJobs, rescheduleAutomationJob, runAutomationJobNow,
  seedMatchdayJobs, setAutomationJobCancelled, setSchedulerPaused,
} from './matchdayAutomation.service.js';

const JOB_STATUSES = ['pending', 'running', 'completed', 'failed', 'cancelled'] as const;
const JOB_STEPS = ['matchday_closure', 'postponed_match_sum', 'postponed_recheck'] as const;
const idOf = (value: any): number | null => {
  const id = Number(value?.id ?? value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const queryValue = (value: unknown) => (Array.isArray(value) ? value[0] : value) as string | undefined;
const positiveInt = (value: unknown) => {
  const parsed = Number.parseInt(String(queryValue(value) ?? ''), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

function fail(res: Response, error: any) {
  if (error instanceof SchedulerAdminError) return res.status(error.status).json({ message: error.message });
  console.error('[scheduler-admin]', error);
  return res.status(500).json({ message: error?.message ?? 'Error inesperado' });
}

function jobView(job: MatchdayAutomationJob) {
  const league: any = job.league;
  const matchday: any = job.matchday;
  const match: any = job.gameMatch;
  return {
    id: job.id, step: job.step, status: job.status, runAt: job.runAt, attempts: job.attempts,
    lastError: job.lastError ?? null, idempotencyKey: job.idempotencyKey, payload: job.payload ?? null,
    leaseUntil: job.leaseUntil ?? null, startedAt: job.startedAt ?? null, finishedAt: job.finishedAt ?? null,
    createdAt: (job as any).createdAt ?? null, updatedAt: (job as any).updatedAt ?? null,
    league: league ? { id: idOf(league), name: league.name ?? null, idEnApi: league.idEnApi ?? null } : null,
    matchday: matchday ? {
      id: idOf(matchday), season: matchday.season ?? null, matchdayNumber: matchday.matchdayNumber ?? null,
      status: matchday.status ?? null, closureCompletedAt: matchday.closureCompletedAt ?? null,
    } : null,
    match: match ? {
      id: idOf(match), homeTeam: match.homeTeam ?? null, awayTeam: match.awayTeam ?? null,
      startDateTime: match.startDateTime ?? null, status: match.status ?? null,
    } : null,
  };
}

/** GET /api/admin/scheduler: runtime state plus a count of persisted jobs per status. */
async function getStatus(_req: Request, res: Response) {
  try {
    const em = orm.em.fork();
    const counts: Record<string, number> = {};
    for (const status of JOB_STATUSES) counts[status] = await em.count(MatchdayAutomationJob, { status });
    const nextJob = await em.findOne(MatchdayAutomationJob, { status: { $in: ['pending', 'failed'] } },
      { orderBy: [{ runAt: 'asc' }, { id: 'asc' }], populate: ['league', 'matchday', 'gameMatch'] });
    const overdue = await em.count(MatchdayAutomationJob, { status: { $in: ['pending', 'failed'] }, runAt: { $lte: new Date() } });
    const withErrors = await em.count(MatchdayAutomationJob, { status: { $in: ['pending', 'failed'] }, lastError: { $ne: null } });
    const activeLeagues = new Set((await em.find(Tournament, { initialDrawState: { $in: [...PLAYING_DRAW_STATES] } }, { fields: ['league'] }))
      .map(tournament => idOf(tournament.league)).filter(Boolean)).size;
    res.status(200).json({ message: 'scheduler status', data: {
      runtime: getSchedulerRuntime(), counts, overdue, withErrors, activeLeagues, nextJob: nextJob ? jobView(nextJob) : null,
    } });
  } catch (error) { fail(res, error); }
}

/** GET /api/admin/scheduler/jobs?status=&step=&leagueId=&limit=&offset= */
async function listJobs(req: Request, res: Response) {
  try {
    const status = queryValue(req.query.status);
    const step = queryValue(req.query.step);
    const leagueId = positiveInt(req.query.leagueId);
    const limit = Math.min(positiveInt(req.query.limit) ?? 50, 200);
    const offset = Math.max(0, Number.parseInt(String(queryValue(req.query.offset) ?? '0'), 10) || 0);
    if (status && !(JOB_STATUSES as readonly string[]).includes(status)) return res.status(400).json({ message: 'status inválido' });
    if (step && !(JOB_STEPS as readonly string[]).includes(step)) return res.status(400).json({ message: 'step inválido' });
    const where: Record<string, unknown> = {
      ...(status ? { status } : {}), ...(step ? { step } : {}), ...(leagueId ? { league: leagueId } : {}),
    };
    // Active work first by its next attempt; finished work by most recent.
    const finished = status === 'completed' || status === 'cancelled';
    const [jobs, total] = await orm.em.fork().findAndCount(MatchdayAutomationJob, where, {
      populate: ['league', 'matchday', 'gameMatch'], limit, offset,
      orderBy: finished ? [{ updatedAt: 'desc' }, { id: 'desc' }] as any : [{ runAt: 'asc' }, { id: 'asc' }],
    });
    res.status(200).json({ message: 'scheduler jobs', data: { total, limit, offset, jobs: jobs.map(jobView) } });
  } catch (error) { fail(res, error); }
}

async function pause(_req: Request, res: Response) {
  res.status(200).json({ message: 'scheduler paused', data: setSchedulerPaused(true) });
}

async function resume(_req: Request, res: Response) {
  res.status(200).json({ message: 'scheduler resumed', data: setSchedulerPaused(false) });
}

/** Rebuilds the plan from the local fixture (no provider calls) and repairs missing markets. */
async function seedNow(_req: Request, res: Response) {
  try {
    const ran = await seedMatchdayJobs({ force: true });
    if (!ran) return res.status(409).json({ message: 'La planificación ya se está ejecutando.' });
    res.status(200).json({ message: 'scheduler seeded', data: getSchedulerRuntime().lastSeed });
  } catch (error) { fail(res, error); }
}

/** Runs every job that is already due (it may call the provider). */
async function processNow(_req: Request, res: Response) {
  try {
    const summary = await processDueMatchdayJobs({ force: true });
    if (!summary) return res.status(409).json({ message: 'El scheduler ya está procesando trabajos.' });
    res.status(200).json({ message: 'due jobs processed', data: { summary, lastProcess: getSchedulerRuntime().lastProcess } });
  } catch (error) { fail(res, error); }
}

/** POST /api/admin/scheduler/markets { leagueId? }: publishes missing markets for dates with open bids. */
async function ensureMarkets(req: Request, res: Response) {
  try {
    const requested = positiveInt(req.body?.leagueId);
    const leagueIds = requested ? [requested] : [...new Set((await orm.em.fork().find(Tournament,
      { initialDrawState: { $in: [...PLAYING_DRAW_STATES] } }, { fields: ['league'] })).map(t => idOf(t.league)).filter((id): id is number => !!id))];
    const results = [];
    for (const leagueId of leagueIds) results.push({ leagueId, tournaments: await ensureLeagueMarkets(leagueId) });
    res.status(200).json({ message: 'markets checked', data: results });
  } catch (error) { fail(res, error); }
}

function jobIdFrom(req: Request) {
  const id = positiveInt(req.params.id);
  if (!id) throw new SchedulerAdminError(400, 'id inválido');
  return id;
}

async function runJob(req: Request, res: Response) {
  try {
    const result = await runAutomationJobNow(jobIdFrom(req));
    res.status(200).json({ message: 'job executed', data: { outcome: result.outcome, job: result.job ? jobView(result.job) : null } });
  } catch (error) { fail(res, error); }
}

async function rescheduleJob(req: Request, res: Response) {
  try {
    const raw = req.body?.runAt;
    const runAt = typeof raw === 'string' || typeof raw === 'number' ? new Date(raw) : new Date(NaN);
    const job = await rescheduleAutomationJob(jobIdFrom(req), runAt);
    res.status(200).json({ message: 'job rescheduled', data: jobView(job) });
  } catch (error) { fail(res, error); }
}

async function cancelJob(req: Request, res: Response) {
  try { res.status(200).json({ message: 'job cancelled', data: jobView(await setAutomationJobCancelled(jobIdFrom(req), true)) }); }
  catch (error) { fail(res, error); }
}

async function reactivateJob(req: Request, res: Response) {
  try { res.status(200).json({ message: 'job reactivated', data: jobView(await setAutomationJobCancelled(jobIdFrom(req), false)) }); }
  catch (error) { fail(res, error); }
}

export { getStatus, listJobs, pause, resume, seedNow, processNow, ensureMarkets, runJob, rescheduleJob, cancelJob, reactivateJob };
