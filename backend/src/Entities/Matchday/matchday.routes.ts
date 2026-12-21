import { Router } from 'express';
import { sanitizeMatchdayInput, findAll, findOne, getFixture, add, update, remove } from './matchday.controler.js';

export const MatchdayRouter = Router();

MatchdayRouter.get('/', findAll);
// Must be declared before '/:id'.
MatchdayRouter.get('/fixture', getFixture);
MatchdayRouter.get('/:id', findOne);
MatchdayRouter.post('/', sanitizeMatchdayInput, add);
MatchdayRouter.put('/:id', sanitizeMatchdayInput, update);
MatchdayRouter.patch('/:id', sanitizeMatchdayInput, update);
MatchdayRouter.delete('/:id', remove);
