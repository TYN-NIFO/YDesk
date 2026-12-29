import express from 'express';
import { auth } from '../middleware/auth.js';
import { rbac } from '../middleware/rbac.js';
import { COMPANY_ROLES, TEAM_ROLES } from '../services/worklogAccess.js';
import * as mine from '../controllers/worklogMyController.js';
import * as team from '../controllers/worklogTeamController.js';
import * as admin from '../controllers/worklogAdminController.js';

const router = express.Router();

// Same switch as the timesheet itself.
router.use((req, res, next) => (process.env.TIMESHEET_ENABLED === 'true' ? next() : res.status(404).json({ error: 'Timesheet is not enabled' })), auth);

// Everyone, for their own time
router.get('/week', mine.myWeek);
router.post('/week/submit', mine.submitWeek);
router.post('/week/recall', mine.recallWeek);
router.post('/late-requests', mine.requestLateEntry);
router.get('/status', mine.myStatus);
router.put('/status', mine.saveStatus);
router.post('/blockers/:id/resolve', mine.resolveBlocker);
router.get('/pins', mine.getPins);
router.put('/pins', mine.savePins);
router.post('/copy', mine.copyEntries);
router.get('/summary', mine.mySummary);
router.get('/summary/export', mine.exportSummary);

// Supervisors for their people, executives and administrators for everyone
const teams = express.Router();
teams.use(rbac(TEAM_ROLES));
teams.get('/day', team.day);
teams.post('/remind', team.remind);
teams.get('/blockers', team.blockers);
teams.get('/weeks', team.weeks);
teams.get('/weeks/:id', team.weekEntries);
teams.post('/weeks/decide', team.decideWeeks);
teams.get('/late-requests', team.lateRequests);
teams.post('/late-requests/:id/decide', team.decideLateRequest);
teams.get('/workload', team.workload);
teams.get('/chase', admin.teamChase);
router.use('/team', teams);

router.get('/insights', rbac(COMPANY_ROLES), admin.insights);
router.get('/insights/capacity', rbac(COMPANY_ROLES), admin.capacityView);

const admins = express.Router();
admins.use(rbac(['admin']));
admins.get('/settings', admin.readSettings);
admins.put('/settings', admin.saveSettings);
admins.get('/assignments', admin.assignments);
admins.put('/assignments/:projectId', admin.saveAssignment);
admins.get('/compliance', admin.compliance);
admins.get('/entries', admin.employeeEntries);
admins.post('/entries', admin.addCorrection);
admins.patch('/entries/:id', admin.correctEntry);
admins.delete('/entries/:id', admin.removeEntry);
admins.get('/history', admin.history);
admins.post('/import', admin.importOldHours);
router.use('/admin', admins);

export default router;
