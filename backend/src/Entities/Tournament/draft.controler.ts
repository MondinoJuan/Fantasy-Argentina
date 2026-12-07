import type { Request, Response } from 'express';
import { orm } from '../../shared/db/orm.js';
import { gameError } from '../../shared/http/game-error.js';
import { draftState, makePick, openDraftStream, setReady } from '../../shared/services/draft.service.js';

const idParam = (req: Request) => Number.parseInt(String(req.params.id ?? ''), 10);

/** GET /tournaments/:id/draft — full public state (also the reconnection snapshot). */
export async function getDraft(req: Request, res: Response) {
  try { res.json({ data: await draftState(orm.em.fork(), idParam(req)) }); }
  catch (error) { gameError(res, error); }
}

/** GET /tournaments/:id/draft-stream — server-sent events; the open connection is the participant's presence. */
export async function draftStream(req: Request, res: Response) {
  try { await openDraftStream(req, res, idParam(req), req.authUser!); }
  catch (error) { gameError(res, error); }
}

/** POST /tournaments/:id/ready { ready: boolean } */
export async function ready(req: Request, res: Response) {
  try { res.json({ data: await setReady(orm.em.fork(), idParam(req), req.authUser!, req.body?.ready === true) }); }
  catch (error) { gameError(res, error); }
}

/** POST /tournaments/:id/draft-pick { realPlayerId } */
export async function pick(req: Request, res: Response) {
  try { res.json({ data: await makePick(orm.em.fork(), idParam(req), req.authUser!, Number(req.body?.realPlayerId)) }); }
  catch (error) { gameError(res, error); }
}
