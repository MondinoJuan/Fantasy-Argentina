import { Router } from 'express';
import { sanitizeTournamentInput, findAll, findOne, findOneByPublicCode, getMatchdayAutomationSchedule, add, update, remove, start, organizerSettings, changeOrganizer, summary, sumEndOfMatchdayPoints, settleMarketAndRefreshByLeague } from './tournament.controler.js';

import { getDraft, draftStream, ready, pick } from './draft.controler.js';

export const TournamentRouter = Router();

TournamentRouter.get('/', findAll);
TournamentRouter.get('/by-public-code/:publicCode', findOneByPublicCode);
TournamentRouter.get('/matchday-automation-schedule', getMatchdayAutomationSchedule);
TournamentRouter.get('/:id', findOne);
TournamentRouter.get('/:id/summary/:matchdayId', summary);
TournamentRouter.get('/:id/draft', getDraft);
TournamentRouter.get('/:id/draft-stream', draftStream);
TournamentRouter.post('/:id/ready', ready);
TournamentRouter.post('/:id/draft-pick', pick);
TournamentRouter.post('/', sanitizeTournamentInput, add);
TournamentRouter.post('/:id/start', start);
TournamentRouter.patch('/:id/organizer', organizerSettings);
TournamentRouter.post('/:id/organizer', changeOrganizer);
TournamentRouter.post('/sum-end-of-matchday-points', sumEndOfMatchdayPoints);
TournamentRouter.post('/settle-market-and-refresh-by-league', settleMarketAndRefreshByLeague);
TournamentRouter.put('/:id', sanitizeTournamentInput, update);
TournamentRouter.patch('/:id', sanitizeTournamentInput, update);
TournamentRouter.delete('/:id', remove);
