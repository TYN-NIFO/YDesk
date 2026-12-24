import express from 'express';
import { auth } from '../middleware/auth.js';
import * as mine from '../controllers/worklogMyController.js';

const router = express.Router();

// Same switch as the timesheet itself.
router.use((req, res, next) => (process.env.TIMESHEET_ENABLED === 'true' ? next() : res.status(404).json({ error: 'Timesheet is not enabled' })), auth);

// Everyone, for their own time only
router.get('/week', mine.myWeek);
router.get('/status', mine.myStatus);
router.put('/status', mine.saveStatus);
router.get('/pins', mine.getPins);
router.put('/pins', mine.savePins);
router.post('/copy', mine.copyEntries);
router.get('/summary', mine.mySummary);
router.get('/summary/export', mine.exportSummary);

export default router;
