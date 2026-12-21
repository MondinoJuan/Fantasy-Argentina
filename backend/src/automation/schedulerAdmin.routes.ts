import { Router } from 'express';
import { requireRole } from '../shared/http/auth.middleware.js';
import {
  getStatus, listJobs, pause, resume, seedNow, processNow, ensureMarkets, runJob, rescheduleJob, cancelJob, reactivateJob,
} from './schedulerAdmin.controller.js';

/** Mounted at /api/admin/scheduler. Superadmin only (also denied for users by the game access policy). */
export const SchedulerAdminRouter = Router();

SchedulerAdminRouter.use(requireRole(['SUPERADMIN']));
SchedulerAdminRouter.get('/', getStatus);
SchedulerAdminRouter.get('/jobs', listJobs);
SchedulerAdminRouter.post('/pause', pause);
SchedulerAdminRouter.post('/resume', resume);
SchedulerAdminRouter.post('/seed', seedNow);
SchedulerAdminRouter.post('/process', processNow);
SchedulerAdminRouter.post('/markets', ensureMarkets);
SchedulerAdminRouter.post('/jobs/:id/run', runJob);
SchedulerAdminRouter.patch('/jobs/:id', rescheduleJob);
SchedulerAdminRouter.post('/jobs/:id/cancel', cancelJob);
SchedulerAdminRouter.post('/jobs/:id/reactivate', reactivateJob);
