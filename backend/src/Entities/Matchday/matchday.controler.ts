import { Request, Response, NextFunction } from 'express';
import { Matchday } from './matchday.entity.js';
import { orm } from '../../shared/db/orm.js';
import { MATCHDAY_STATUSES, isEnumValue } from '../../shared/domain-enums.js';
import { LockMode } from '@mikro-orm/core';
import { League } from '../League/league.entity.js';
import { cancelTransfersForMatchday } from '../../shared/services/gameCommands.service.js';
import { entityId } from '../../shared/domain/game-rules.js';
import { catalogTournamentId, tournamentLeagueId } from '../../shared/services/tournamentCatalog.service.js';
import { buildLocalFixture } from './matchdayFixture.service.js';

const em = orm.em;

function parseId(idParam: string | string[] | undefined) {
  const rawId = Array.isArray(idParam) ? idParam[0] : idParam;
  return Number.parseInt(rawId ?? '', 10);
}

function sanitizeMatchdayInput(req: Request, res: Response, next: NextFunction) {
  req.body.sanitizeMatchdayInput = {
    league: req.body.league ?? req.body.leagueId,
    season: req.body.season,
    matchdayNumber: req.body.matchdayNumber,
    startDate: req.body.startDate,
    endDate: req.body.endDate,
    autoUpdateAt: req.body.autoUpdateAt ?? req.body.auto_update_at,
    nextPostponedCheckAt: req.body.nextPostponedCheckAt ?? req.body.next_postponed_check_at,
    status: req.body.status,
  };

  Object.keys(req.body.sanitizeMatchdayInput).forEach((key) => {
    if (req.body.sanitizeMatchdayInput[key] === undefined) {
      delete req.body.sanitizeMatchdayInput[key];
    }
  });
  next();
}

async function findAll(req: Request, res: Response) {
  try {
    const tournamentId = catalogTournamentId(req.query as any);
    const where = tournamentId ? { league: await tournamentLeagueId(em as any, tournamentId) } : {};
    const items = await em.find(Matchday, where, { populate: ['league'] });
    res.status(200).json({ message: 'found all matchdays', data: items });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function findOne(req: Request, res: Response) {
  try {
    const id = parseId(req.params.id);
    const item = await em.findOneOrFail(Matchday, { id }, { populate: ['league'] });
    res.status(200).json({ message: 'found matchday', data: item });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function add(req: Request, res: Response) {
  try {
    if (req.body.sanitizeMatchdayInput.status !== undefined && !isEnumValue(MATCHDAY_STATUSES, req.body.sanitizeMatchdayInput.status)) {
      res.status(400).json({ message: `status must be one of: ${MATCHDAY_STATUSES.join(', ')}` });
      return;
    }

    const item = em.create(Matchday, req.body.sanitizeMatchdayInput);
    await em.flush();
    res.status(201).json({ message: 'matchday created', data: item });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function update(req: Request, res: Response) {
  try {
    if (req.body.sanitizeMatchdayInput.status !== undefined && !isEnumValue(MATCHDAY_STATUSES, req.body.sanitizeMatchdayInput.status)) {
      res.status(400).json({ message: `status must be one of: ${MATCHDAY_STATUSES.join(', ')}` });
      return;
    }

    const id = parseId(req.params.id);
    const itemToUpdate = await orm.em.fork().transactional(async tx => {
      const date = await tx.findOneOrFail(Matchday, id);
      await tx.findOneOrFail(League, entityId(date.league), { lockMode: LockMode.PESSIMISTIC_WRITE });
      await tx.refresh(date);
      if (req.body.sanitizeMatchdayInput.status === 'cancelled') await cancelTransfersForMatchday(tx, date);
      return tx.assign(date, req.body.sanitizeMatchdayInput);
    });
    res.status(200).json({ message: 'matchday updated', data: itemToUpdate });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function remove(req: Request, res: Response) {
  try {
    const id = parseId(req.params.id);
    await orm.em.fork().transactional(async tx => {
      const date = await tx.findOneOrFail(Matchday, id);
      await tx.findOneOrFail(League, entityId(date.league), { lockMode: LockMode.PESSIMISTIC_WRITE });
      await cancelTransfersForMatchday(tx, date);
      await tx.flush();
      tx.remove(date);
    });
    res.status(200).json({ message: 'matchday deleted' });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

function parsePositiveQueryInt(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** GET /api/matchdays/fixture?leagueId=: the persisted fixture, readable by any signed-in user. */
async function getFixture(req: Request, res: Response) {
  try {
    const leagueId = parsePositiveQueryInt(req.query.leagueId);
    const competitionId = parsePositiveQueryInt(req.query.competitionId);
    if (!leagueId && !competitionId) {
      res.status(400).json({ message: 'leagueId or competitionId is required' });
      return;
    }
    const data = await buildLocalFixture(em.fork(), { leagueId, competitionId });
    res.status(200).json({ message: 'local persisted fixture recovered', data });
  } catch (error: any) {
    console.error('[matchdays][fixture]', error);
    res.status(500).json({ message: error.message });
  }
}

export { sanitizeMatchdayInput, findAll, findOne, getFixture, add, update, remove };
