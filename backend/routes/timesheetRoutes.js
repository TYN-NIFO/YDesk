import express from 'express';
import { auth } from '../middleware/auth.js';
import { listEntries, saveEntry, updateEntry, deleteEntry } from '../controllers/timesheetController.js';

const router = express.Router();

// The timesheet is behind a switch until it is ready for everyone: set TIMESHEET_ENABLED=true to turn it on.
const isEnabled = () => process.env.TIMESHEET_ENABLED === 'true';

// Always available, so the menu can hide the Timesheet tab while it is off.
router.get('/status', auth, (req, res) => res.json({ enabled: isEnabled() }));

router.use((req, res, next) => (isEnabled() ? next() : res.status(404).json({ error: 'Timesheet is not enabled' })));

router.get('/', auth, listEntries);
router.post('/', auth, saveEntry);
router.patch('/:id', auth, updateEntry);
router.delete('/:id', auth, deleteEntry);

export default router;
