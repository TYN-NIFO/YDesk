import express from 'express';
import multer from 'multer';
import { auth } from '../middleware/auth.js';
import { rbac } from '../middleware/rbac.js';
import { listEntries, saveEntry, updateEntry, deleteEntry } from '../controllers/timesheetController.js';
import { downloadTemplate, importTimesheet, submitSheet, MAX_UPLOAD_BYTES } from '../controllers/timesheetImportController.js';
import { timesheetSummary, employeeTimesheet, exportTimesheet, teamDsr } from '../controllers/timesheetReportController.js';
import { projectProgressList, projectProgress } from '../controllers/projectProgressController.js';

const router = express.Router();

// The timesheet is behind a switch until it is ready for everyone: set TIMESHEET_ENABLED=true to turn it on.
const isEnabled = () => process.env.TIMESHEET_ENABLED === 'true';

// Always available, so the menu can hide the Timesheet tab while it is off.
router.get('/status', auth, (req, res) => res.json({ enabled: isEnabled() }));

router.use((req, res, next) => (isEnabled() ? next() : res.status(404).json({ error: 'Timesheet is not enabled' })));

// Everybody logs their own time: every account holds the employee role, whatever else it can do.
const loggers = ['employee'];
// Who can look at employees' timesheets (a manager only sees their own team), and who can export them.
const viewers = ['manager', 'hr', 'finance_manager', 'admin'];
const exporters = ['hr', 'finance_manager', 'admin'];

router.get('/', auth, rbac(loggers), listEntries);
router.post('/', auth, rbac(loggers), saveEntry);
// Fill-in-Excel way of adding many entries: download the template, fill it, upload it. The file is kept in memory only.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
const takeFile = (req, res, next) => upload.single('file')(req, res, (error) => {
  if (!error) return next();
  const tooBig = error.code === 'LIMIT_FILE_SIZE';
  res.status(400).json({ error: tooBig ? `The file is too large (max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB)` : 'Upload one Excel file' });
});
router.get('/template', auth, rbac(loggers), downloadTemplate);
router.post('/import', auth, rbac(loggers), takeFile, importTimesheet);
// The same checks for rows typed into the sheet screen (JSON instead of a file).
router.post('/sheet', auth, rbac(loggers), submitSheet);
router.get('/summary', auth, rbac(viewers), timesheetSummary);
router.get('/team', auth, rbac(viewers), teamDsr);
router.get('/employee/:id', auth, rbac(viewers), employeeTimesheet);
router.get('/export', auth, rbac(exporters), exportTimesheet);
// Project progress. Open to every signed-in user, but each person only gets the projects they manage
// (admin and finance manager get all of them).
router.get('/projects', auth, projectProgressList);
router.get('/projects/:id', auth, projectProgress);
router.patch('/:id', auth, rbac(loggers), updateEntry);
router.delete('/:id', auth, rbac(loggers), deleteEntry);

export default router;
