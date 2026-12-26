import express from 'express';
import crypto from 'node:crypto';
import { runWorklogEmails } from '../services/worklogEmails.js';

// Called by a scheduler. Needs its own token, only previews unless dryRun is false,
// and sends nothing until TIMESHEET_EMAILS_ENABLED=true.
export function createWorklogJobRouter(runJob = runWorklogEmails) {
  const router = express.Router();
  router.post('/timesheet-emails', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = process.env.TIMESHEET_JOB_TOKEN;
    if (process.env.TIMESHEET_ENABLED !== 'true' || !token || token.length < 32) return res.status(503).json({ error: 'Timesheet emails are not configured' });
    const expected = Buffer.from(`Bearer ${token}`);
    const provided = Buffer.from(req.get('Authorization') || '');
    if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return res.status(401).json({ error: 'Job authentication required' });
    const dryRun = req.body?.dryRun !== false;
    if (!dryRun && process.env.TIMESHEET_EMAILS_ENABLED !== 'true') return res.status(503).json({ error: 'Timesheet emails are switched off' });
    try {
      const result = await runJob({ dryRun });
      return res.status(result.reminders?.failed || result.weeklySummary?.failed ? 503 : 200).json(result);
    } catch (error) {
      console.error('Timesheet email job failed:', error.message);
      return res.status(503).json({ error: 'Timesheet email job could not complete' });
    }
  });
  return router;
}
