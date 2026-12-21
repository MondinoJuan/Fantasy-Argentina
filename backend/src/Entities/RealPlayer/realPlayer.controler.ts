import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { RealPlayer } from './realPlayer.entity.js';
import { orm } from '../../shared/db/orm.js';
import { RealTeam } from '../RealTeam/realTeam.entity.js';
import { League } from '../League/league.entity.js';
import { requestSportsApiPro } from '../../integrations/sportsapipro/sportsapipro.client.js';
import { PLAYER_POSITIONS, isEnumValue } from '../../shared/domain-enums.js';
import { getRealPlayerLeagueTranslatedValuesMap, upsertRealPlayerLeagueTranslatedValue } from '../RealPlayerLeagueValue/realPlayerLeagueValue.service.js';
import { evolveLeaguePrices } from '../../shared/services/playerPrices.service.js';
import { getTeamIdsByLeague } from '../RealTeamLeagueParticipation/realTeamLeagueParticipation.service.js';
import { catalogTournamentId, tournamentRealPlayerIds } from '../../shared/services/tournamentCatalog.service.js';
import { leaguePriceLimits, translatePlayerPrice } from '../../shared/domain/player-prices.js';

const em = orm.em;

type SyncPlayersJobStatus = 'queued' | 'running' | 'completed' | 'failed';

type SyncPlayersByLeagueJobState = {
  jobId: string;
  status: SyncPlayersJobStatus;
  leagueId: number | null;
  leagueIdEnApi: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  teamsTotal: number;
  teamsProcessed: number;
  rows: number;
  created: number;
  updated: number;
  errors: Array<{ teamIdEnApi: number; message: string }>;
  lastError: string | null;
  createdAtDate: Date;
  startedAtDate: Date | null;
  finishedAtDate: Date | null;
};

const syncPlayersByLeagueJobs = new Map<string, SyncPlayersByLeagueJobState>();
const MAX_SYNC_PLAYERS_JOBS_TRACKED = 50;

// ── Translate Prices Job ────────────────────────────────────────────────────

type TranslatePricesJobStatus = 'queued' | 'running' | 'completed' | 'failed';

type TranslatePricesJobState = {
  jobId: string;
  status: TranslatePricesJobStatus;
  leagueId: number;
  createdAtDate: Date;
  startedAtDate: Date | null;
  finishedAtDate: Date | null;
  lastError: string | null;
  result: {
    leagueName: string;
    limiteMin: number;
    limiteMax: number;
    usedLeagueConfiguredLimits: boolean;
    valueReal_MinDeLeague: number;
    valueReal_MaxDeLeague: number;
    realTeamsIds: number[];
    realPlayersInLeague: number;
    translatedPlayers: number;
    /** Players that already had a price (kept, it may have evolved with ratings). */
    alreadyPricedPlayers: number;
    playersWithoutValue: number;
    /** Prices moved by the players' ratings (same rule the matchday closure applies). */
    evolvedPlayers: number;
  } | null;
};

const translatePricesJobs = new Map<string, TranslatePricesJobState>();
const MAX_TRANSLATE_PRICES_JOBS_TRACKED = 50;

function buildTranslatePricesJobSnapshot(job: TranslatePricesJobState) {
  return {
    jobId: job.jobId,
    status: job.status,
    leagueId: job.leagueId,
    createdAt: job.createdAtDate.toISOString(),
    startedAt: job.startedAtDate ? job.startedAtDate.toISOString() : null,
    finishedAt: job.finishedAtDate ? job.finishedAtDate.toISOString() : null,
    lastError: job.lastError,
    result: job.result,
  };
}

function pruneTranslatePricesJobs() {
  if (translatePricesJobs.size <= MAX_TRANSLATE_PRICES_JOBS_TRACKED) return;
  const ordered = [...translatePricesJobs.values()].sort(
    (a, b) => a.createdAtDate.getTime() - b.createdAtDate.getTime(),
  );
  while (ordered.length > MAX_TRANSLATE_PRICES_JOBS_TRACKED) {
    const oldest = ordered.shift();
    if (!oldest) break;
    translatePricesJobs.delete(oldest.jobId);
  }
}

function buildSyncPlayersJobSnapshot(job: SyncPlayersByLeagueJobState) {
  return {
    jobId: job.jobId,
    status: job.status,
    leagueId: job.leagueId,
    leagueIdEnApi: job.leagueIdEnApi,
    createdAt: job.createdAtDate.toISOString(),
    startedAt: job.startedAtDate ? job.startedAtDate.toISOString() : null,
    finishedAt: job.finishedAtDate ? job.finishedAtDate.toISOString() : null,
    teamsTotal: job.teamsTotal,
    teamsProcessed: job.teamsProcessed,
    rows: job.rows,
    created: job.created,
    updated: job.updated,
    errors: [...job.errors],
    lastError: job.lastError,
  };
}

function pruneSyncPlayersByLeagueJobs() {
  if (syncPlayersByLeagueJobs.size <= MAX_SYNC_PLAYERS_JOBS_TRACKED) {
    return;
  }

  const ordered = [...syncPlayersByLeagueJobs.values()].sort(
    (a, b) => a.createdAtDate.getTime() - b.createdAtDate.getTime(),
  );

  while (ordered.length > MAX_SYNC_PLAYERS_JOBS_TRACKED) {
    const oldest = ordered.shift();
    if (!oldest) break;
    syncPlayersByLeagueJobs.delete(oldest.jobId);
  }
}

function getRunningSyncPlayersJobByLeague(leagueId: number | null, leagueIdEnApi: number | null) {
  for (const job of syncPlayersByLeagueJobs.values()) {
    if (job.status !== 'queued' && job.status !== 'running') {
      continue;
    }

    if (leagueId !== null && job.leagueId === leagueId) {
      return job;
    }

    if (leagueIdEnApi !== null && job.leagueIdEnApi === leagueIdEnApi) {
      return job;
    }
  }

  return null;
}

function parseId(idParam: string | string[] | undefined) {
  const rawId = Array.isArray(idParam) ? idParam[0] : idParam;
  return Number.parseInt(rawId ?? '', 10);
}

function parseOptionalBodyNumber(value: unknown): number | null {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

async function resolveTeamIdsByLeagueFilter(
  localEm: typeof orm.em,
  leagueId: number | null,
  leagueIdEnApi: number | null,
): Promise<number[]> {
  if (leagueId !== null) {
    return getTeamIdsByLeague(localEm as any, leagueId);
  }

  if (leagueIdEnApi !== null) {
    const league = await localEm.findOne(League, { idEnApi: leagueIdEnApi });
    if (!league || typeof league.id !== 'number') {
      return [];
    }
    return getTeamIdsByLeague(localEm as any, Number(league.id));
  }

  return [];
}

function sanitizeRealPlayerInput(req: Request, res: Response, next: NextFunction) {
  const sanitizedValue = req.body.value === undefined ? undefined : toNumber(req.body.value);
  const sanitizedValueCurrency = req.body.valueCurrency === undefined
    ? undefined
    : normalizeCurrencyCode(req.body.valueCurrency);
  const sanitizedTranslatedValue = req.body.translatedValue === undefined ? undefined : toNumber(req.body.translatedValue);
  const shouldApplyValueFallback = isNullTextValue(req.body.value);

  req.body.sanitizeRealPlayerInput = {
    idEnApi: req.body.idEnApi,
    name: req.body.name,
    position: req.body.position,
    realTeam: req.body.realTeam ?? req.body.realTeamId,
    valueCurrency: shouldApplyValueFallback ? 'EUR' : sanitizedValueCurrency,
    value: shouldApplyValueFallback ? 2_000_000 : sanitizedValue,
    translatedValue: sanitizedTranslatedValue,
    active: req.body.active,
  };

  Object.keys(req.body.sanitizeRealPlayerInput).forEach((key) => {
    if (req.body.sanitizeRealPlayerInput[key] === undefined) {
      delete req.body.sanitizeRealPlayerInput[key];
    }
  });
  next();
}

async function findAll(req: Request, res: Response) {
  try {
    const tournamentId = catalogTournamentId(req.query as any);
    const where = tournamentId ? { id: { $in: (await tournamentRealPlayerIds(em as any, tournamentId)).playerIds } } : {};
    const items = await em.find(RealPlayer, where, { populate: ['realTeam'] });
    res.status(200).json({ message: 'found all real players', data: items });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}


async function findByIdEnApi(req: Request, res: Response) {
  try {
    const idEnApi = parseId(req.params.idEnApi);

    if (!Number.isFinite(idEnApi)) {
      res.status(400).json({ message: 'idEnApi must be a valid number' });
      return;
    }

    const item = await em.findOneOrFail(RealPlayer, { idEnApi }, { populate: ['realTeam'] });
    res.status(200).json({ message: 'found real player by idEnApi', data: item });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function findOne(req: Request, res: Response) {
  try {
    const id = parseId(req.params.id);
    const item = await em.findOneOrFail(RealPlayer, { id }, { populate: ['realTeam'] });
    res.status(200).json({ message: 'found real player', data: item });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function add(req: Request, res: Response) {
  try {
    if (req.body.sanitizeRealPlayerInput.position !== undefined && !isEnumValue(PLAYER_POSITIONS, req.body.sanitizeRealPlayerInput.position)) {
      res.status(400).json({ message: `position must be one of: ${PLAYER_POSITIONS.join(', ')}` });
      return;
    }

    const item = em.create(RealPlayer, req.body.sanitizeRealPlayerInput);
    await em.flush();
    res.status(201).json({ message: 'real player created', data: item });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function update(req: Request, res: Response) {
  try {
    const id = parseId(req.params.id);
    const itemToUpdate = await em.getReference(RealPlayer, id);

    if (req.body.sanitizeRealPlayerInput.position !== undefined && !isEnumValue(PLAYER_POSITIONS, req.body.sanitizeRealPlayerInput.position)) {
      res.status(400).json({ message: `position must be one of: ${PLAYER_POSITIONS.join(', ')}` });
      return;
    }

    em.assign(itemToUpdate, req.body.sanitizeRealPlayerInput);
    await em.flush();
    res.status(200).json({ message: 'real player updated', data: itemToUpdate });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function remove(req: Request, res: Response) {
  try {
    const id = parseId(req.params.id);
    const item = em.getReference(RealPlayer, id);
    em.remove(item);
    await em.flush();
    res.status(200).json({ message: 'real player deleted' });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}



type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === 'object' ? (value as UnknownRecord) : {};
}

function toInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const normalized = value.replace(/[,\s]/g, '');
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function normalizeCurrencyCode(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

function normalizePosition(positionRaw: unknown): "goalkeeper" | "defender" | "midfielder" | "forward" {
  const value = String(positionRaw ?? '').trim().toLowerCase();
  if (value === 'gk' || value === 'g') return 'goalkeeper';
  if (value === 'd' || value === 'df') return 'defender';
  if (value === 'm' || value === 'mf') return 'midfielder';
  if (value === 'f' || value === 'fw') return 'forward';
  if (value.includes('goal') || value.includes('keeper') || value.includes('gk') || value.includes('arquer') || value.includes('porter')) return 'goalkeeper';
  // "Defensive Midfielder" contains "def": the midfield check must come first.
  if (value.includes('mid') || value.includes('medio') || value.includes('volante')) return 'midfielder';
  if (value.includes('def') || value.includes('back') || value.includes('lateral') || value.includes('zaguer')) return 'defender';
  if (value.includes('for') || value.includes('att') || value.includes('strik') || value.includes('wing') || value.includes('delanter') || value.includes('extrem')) return 'forward';
  if (value) console.warn(`[real-players] posición desconocida "${value}", se asigna mediocampista`);
  return 'midfielder';
}

function readAthleteId(row: UnknownRecord): number | null {
  const player = asRecord(row.player);
  return toInt(
    player.id
    ?? row.id
    ?? row.athleteId
    ?? row.playerId
    ?? row.player_id
    ?? row.athlete_id
    ?? row.player_key,
  );
}

function readPlayerName(row: UnknownRecord, athleteId: number): string {
  const player = asRecord(row.player);
  return String(
    player.name
    ?? row.name
    ?? row.player_name
    ?? row.playerName
    ?? row.athleteName
    ?? row.athlete_name
    ?? `Player ${athleteId}`,
  ).trim();
}

function readPlayerValueCurrency(row: UnknownRecord): string | null {
  const player = asRecord(row.player);
  const marketValue = asRecord(row.marketValue);
  const proposedMarketValueRaw = asRecord(player.proposedMarketValueRaw);
  return normalizeCurrencyCode(
    proposedMarketValueRaw.currency
    ?? player.currency
    ?? player.marketValueCurrency
    ?? player.valueCurrency
    ?? row.valueCurrency
    ?? row.currency
    ?? row.marketValueCurrency
    ?? row.value_currency
    ?? marketValue.currency
    ?? marketValue.currencyCode,
  );
}

function readPlayerValue(row: UnknownRecord): number | null {
  const player = asRecord(row.player);
  const marketValue = asRecord(row.marketValue);
  const proposedMarketValueRaw = asRecord(player.proposedMarketValueRaw);
  return toNumber(
    proposedMarketValueRaw.value
    ?? player.proposedMarketValue
    ?? player.value
    ?? player.marketValue
    ?? row.value
    ?? row.marketValue
    ?? row.market_value
    ?? row.price
    ?? row.marketPrice
    ?? marketValue.value
    ?? marketValue.amount,
  );
}

function readPlayerPosition(row: UnknownRecord): "goalkeeper" | "defender" | "midfielder" | "forward" {
  const player = asRecord(row.player);
  const positionRecord = asRecord(row.position);
  return normalizePosition(
    player.position
    ?? positionRecord.name
    ?? row.position
    ?? row.position_name
    ?? row.positionText
    ?? row.player_type,
  );
}

function extractPlayersRows(payload: unknown): UnknownRecord[] {
  const root = asRecord(payload);
  const data = asRecord(root.data);
  const players = Array.isArray(data.players) ? data.players : [];
  return players
    .map((item) => asRecord(item))
    .filter((item) => toInt(readAthleteId(item)) !== null);
}

function isNullTextValue(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'null';
}

function shouldApplyPersistedValueFallback(value: number | null, valueRaw: unknown): boolean {
  return value === null || isNullTextValue(valueRaw) || valueRaw === null;
}

function normalizePersistedValue(value: number | null, valueRaw: unknown): number | null {
  if (shouldApplyPersistedValueFallback(value, valueRaw)) {
    return 2_000_000;
  }

  return value;
}

function normalizePersistedCurrency(valueCurrency: string | null, valueRaw: unknown): string | null {
  if (valueCurrency === null && (isNullTextValue(valueRaw) || valueRaw === null)) {
    return 'EUR';
  }

  if (valueRaw === null) {
    return 'EUR';
  }

  if (isNullTextValue(valueRaw)) {
    return 'EUR';
  }

  return valueCurrency;
}

async function syncPlayersForTeam(team: RealTeam, localEm: typeof orm.em) {
  const payload = await requestSportsApiPro(`/api/teams/${team.idEnApi}/players`);
  const rows = extractPlayersRows(payload);
  let created = 0;
  let updated = 0;

  for (const row of rows) {
    const athleteId = readAthleteId(row);
    if (athleteId === null) continue;

    const idEnApi = athleteId;

    const name = readPlayerName(row, athleteId);
    const position = readPlayerPosition(row);
    const valueRaw = asRecord(row.player).proposedMarketValue ?? asRecord(row.player).value ?? row.value ?? row.marketValue ?? row.market_value ?? null;
    const valueCurrency = normalizePersistedCurrency(readPlayerValueCurrency(row), valueRaw);
    const value = normalizePersistedValue(readPlayerValue(row), valueRaw);

    const existing = await localEm.findOne(RealPlayer, { idEnApi });
    if (existing) {
      existing.name = name;
      existing.position = position;
      existing.realTeam = team;
      existing.valueCurrency = valueCurrency ?? existing.valueCurrency ?? null;
      existing.value = value ?? existing.value ?? null;
      existing.active = true;
      existing.lastUpdate = new Date();
      updated += 1;
      continue;
    }

    localEm.create(RealPlayer, {
      idEnApi,
      name,
      position,
      realTeam: team,
      valueCurrency,
      value,
      active: true,
      lastUpdate: new Date(),
    } as any);
    created += 1;
  }

  return { rows: rows.length, created, updated, teamIdEnApi: team.idEnApi, teamName: team.name };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let index = 0;

  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      out[current] = await mapper(items[current]);
    }
  });

  await Promise.all(workers);
  return out;
}

async function syncTeamSquadByTeamIdEnApi(req: Request, res: Response) {
  try {
    const teamIdEnApi = Number.parseInt(String(req.body?.teamIdEnApi ?? ''), 10);
    if (!Number.isFinite(teamIdEnApi)) {
      res.status(400).json({ message: 'teamIdEnApi is required number' });
      return;
    }

    const team = await em.findOne(RealTeam, { idEnApi: teamIdEnApi });
    if (!team) {
      const sampleTeams = await em.find(RealTeam, {}, { fields: ['idEnApi', 'name'], limit: 15, orderBy: { id: 'asc' } as any });
      res.status(404).json({
        message: 'real team not found locally',
        hint: 'Verificá que el Team ID en API sea correcto y que el equipo esté sincronizado localmente.',
        sampleLocalTeams: sampleTeams.map((item: any) => ({ idEnApi: item.idEnApi, name: item.name })),
      });
      return;
    }

    const stats = await syncPlayersForTeam(team, em);
    await em.flush();
    res.status(200).json({ message: 'team squad synced', data: stats });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}


async function translatePricesByLeague(req: Request, res: Response) {
  try {
    const leagueId = parseOptionalBodyNumber(req.body?.leagueId);

    if (leagueId === null || !Number.isFinite(leagueId) || leagueId <= 0) {
      res.status(400).json({ message: 'leagueId is required number' });
      return;
    }

    // Validaciones rápidas antes de encolar (para fallar pronto sin iniciar job)
    const league = await em.findOne(League, { id: leagueId });
    if (!league) {
      res.status(404).json({ message: 'league not found', data: { leagueId } });
      return;
    }

    const createdAt = new Date();
    const job: TranslatePricesJobState = {
      jobId: randomUUID(),
      status: 'queued',
      leagueId,
      createdAtDate: createdAt,
      startedAtDate: null,
      finishedAtDate: null,
      lastError: null,
      result: null,
    };

    translatePricesJobs.set(job.jobId, job);
    pruneTranslatePricesJobs();

    void runTranslatePricesJob(job.jobId);

    res.status(202).json({
      message: 'translate prices job started',
      data: buildTranslatePricesJobSnapshot(job),
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function runTranslatePricesJob(jobId: string): Promise<void> {
  const job = translatePricesJobs.get(jobId);
  if (!job) return;

  job.status = 'running';
  job.startedAtDate = new Date();

  try {
    const jobEm = orm.em.fork();

    const league = await jobEm.findOne(League, { id: job.leagueId });
    if (!league) {
      throw new Error(`league not found: ${job.leagueId}`);
    }

    const { min: limiteMin, max: limiteMax, configured: hasValidConfiguredLimits } = leaguePriceLimits(league);

    const realTeamsIds = await getTeamIdsByLeague(jobEm as any, job.leagueId);

    if (realTeamsIds.length === 0) {
      throw new Error(`no local real teams found for leagueId: ${job.leagueId}`);
    }

    const realPlayers = await jobEm.find(RealPlayer, { realTeam: { $in: realTeamsIds } } as any);

    if (realPlayers.length === 0) {
      throw new Error(`no local real players found for league teams (leagueId: ${job.leagueId})`);
    }

    const valuedPlayers = realPlayers.filter((player) => typeof player.value === 'number' && Number.isFinite(player.value));

    if (valuedPlayers.length === 0) {
      throw new Error(`real players for league have no numeric value to translate (leagueId: ${job.leagueId})`);
    }

    const values = valuedPlayers.map((player) => Number(player.value));
    const valueReal_MinDeLeague = Math.min(...values);
    const valueReal_MaxDeLeague = Math.max(...values);

    let updated = 0;
    let alreadyPriced = 0;
    let withoutValue = 0;
    const previous = await getRealPlayerLeagueTranslatedValuesMap(jobEm, job.leagueId, realPlayers.map(player => player.id!));

    for (const player of realPlayers) {
      const valueReal_dePlayer = typeof player.value === 'number' && Number.isFinite(player.value) ? Number(player.value) : null;

      if (valueReal_dePlayer === null) {
        withoutValue += 1;
        await upsertRealPlayerLeagueTranslatedValue(jobEm, { realPlayer: player, league, translatedValue: null });
        continue;
      }
      if (previous.get(player.id!) != null) {
        // Keeps its price and evolution history; only missing prices are translated.
        alreadyPriced += 1;
        continue;
      }

      const translatedValue = translatePlayerPrice(valueReal_dePlayer, valueReal_MinDeLeague, valueReal_MaxDeLeague, limiteMin, limiteMax);
      // Players that already have a price keep it (and its evolution); only missing prices are filled.
      const row = await upsertRealPlayerLeagueTranslatedValue(jobEm, { realPlayer: player, league, translatedValue });
      if (row.translatedValue === translatedValue) updated += 1;
    }

    await jobEm.flush();
    // Then move every price with the ratings already stored (idempotent: replays the history from its base).
    const evolution = await evolveLeaguePrices(orm.em.fork(), job.leagueId);

    job.status = 'completed';
    job.result = {
      leagueName: league.name,
      limiteMin,
      limiteMax,
      usedLeagueConfiguredLimits: hasValidConfiguredLimits,
      valueReal_MinDeLeague,
      valueReal_MaxDeLeague,
      realTeamsIds,
      realPlayersInLeague: realPlayers.length,
      translatedPlayers: updated,
      alreadyPricedPlayers: alreadyPriced,
      playersWithoutValue: withoutValue,
      evolvedPlayers: evolution.updatedPlayers,
    };
  } catch (error: any) {
    job.status = 'failed';
    job.lastError = error?.message ?? 'Unknown translate prices failure';
  } finally {
    job.finishedAtDate = new Date();
  }
}

async function getTranslatePricesByLeagueJob(req: Request, res: Response) {
  const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
  if (!jobId) {
    res.status(400).json({ message: 'jobId route param is required' });
    return;
  }

  const job = translatePricesJobs.get(jobId);
  if (!job) {
    res.status(404).json({ message: 'translate prices job not found' });
    return;
  }

  res.status(200).json({
    message: 'translate prices job status',
    data: buildTranslatePricesJobSnapshot(job),
  });
}

async function syncByLeagueIdEnApi(req: Request, res: Response) {
  try {
    const leagueId = parseOptionalBodyNumber(req.body?.leagueId);
    const leagueIdEnApi = parseOptionalBodyNumber(req.body?.leagueIdEnApi);

    if (leagueId === null && leagueIdEnApi === null) {
      res.status(400).json({ message: 'leagueId or leagueIdEnApi is required number' });
      return;
    }

    const existingRunningJob = getRunningSyncPlayersJobByLeague(leagueId, leagueIdEnApi);
    if (existingRunningJob) {
      res.status(409).json({
        message: 'sync players job already running for league',
        data: buildSyncPlayersJobSnapshot(existingRunningJob),
      });
      return;
    }

    const teamIds = await resolveTeamIdsByLeagueFilter(em, leagueId, leagueIdEnApi);
    if (teamIds.length === 0) {
      res.status(404).json({
        message: 'no local teams found for league. Sync teams first.',
        filters: { leagueId, leagueIdEnApi },
      });
      return;
    }

    const createdAt = new Date();
    const job: SyncPlayersByLeagueJobState = {
      jobId: randomUUID(),
      status: 'queued',
      leagueId,
      leagueIdEnApi,
      createdAt: createdAt.toISOString(),
      startedAt: null,
      finishedAt: null,
      teamsTotal: teamIds.length,
      teamsProcessed: 0,
      rows: 0,
      created: 0,
      updated: 0,
      errors: [],
      lastError: null,
      createdAtDate: createdAt,
      startedAtDate: null,
      finishedAtDate: null,
    };

    syncPlayersByLeagueJobs.set(job.jobId, job);
    pruneSyncPlayersByLeagueJobs();

    void runSyncPlayersByLeagueJob(job.jobId);

    res.status(202).json({
      message: 'real players sync job started',
      data: buildSyncPlayersJobSnapshot(job),
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function runSyncPlayersByLeagueJob(jobId: string): Promise<void> {
  const job = syncPlayersByLeagueJobs.get(jobId);
  if (!job) {
    return;
  }

  job.status = 'running';
  job.startedAtDate = new Date();

  try {
    const jobEm = orm.em.fork();
    const teamIds = await resolveTeamIdsByLeagueFilter(jobEm, job.leagueId, job.leagueIdEnApi);
    const teams = teamIds.length > 0
      ? await jobEm.find(RealTeam, { id: { $in: teamIds } } as any, { populate: ['league'] }) as RealTeam[]
      : [];
    job.teamsTotal = teams.length;

    const perTeamStats = await mapWithConcurrency<RealTeam, { rows: number; created: number; updated: number; teamIdEnApi: number; teamName: string }>(teams, 6, async (team) => {
      try {
        const stats = await syncPlayersForTeam(team, jobEm);
        job.teamsProcessed += 1;
        return stats;
      } catch (error: any) {
        job.teamsProcessed += 1;
        job.errors.push({
          teamIdEnApi: Number(team.idEnApi),
          message: error?.message ?? 'unknown team sync error',
        });
        return { rows: 0, created: 0, updated: 0, teamIdEnApi: team.idEnApi, teamName: team.name };
      }
    });

    job.rows = perTeamStats.reduce((acc, item) => acc + item.rows, 0);
    job.created = perTeamStats.reduce((acc, item) => acc + item.created, 0);
    job.updated = perTeamStats.reduce((acc, item) => acc + item.updated, 0);

    await jobEm.flush();
    job.status = 'completed';
  } catch (error: any) {
    job.status = 'failed';
    job.lastError = error?.message ?? 'Unknown sync players failure';
  } finally {
    job.finishedAtDate = new Date();
    job.startedAt = job.startedAtDate ? job.startedAtDate.toISOString() : null;
    job.finishedAt = job.finishedAtDate.toISOString();
  }
}

async function getSyncPlayersByLeagueJob(req: Request, res: Response) {
  const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
  if (!jobId) {
    return res.status(400).json({ message: 'jobId route param is required' });
  }

  const job = syncPlayersByLeagueJobs.get(jobId);
  if (!job) {
    return res.status(404).json({ message: 'sync players job not found' });
  }

  return res.status(200).json({
    message: 'sync players job status',
    data: buildSyncPlayersJobSnapshot(job),
  });
}

export { sanitizeRealPlayerInput, findAll, findByIdEnApi, findOne, add, update, remove, syncByLeagueIdEnApi, syncTeamSquadByTeamIdEnApi, translatePricesByLeague, getSyncPlayersByLeagueJob, getTranslatePricesByLeagueJob };
