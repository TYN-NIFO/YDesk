import express from 'express';
import { auth } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/rbac.js';
import { listCodes, createCode, updateCode, listEvents, weeklyCounts } from '../controllers/errorCodeController.js';

// Error codes (BRD 5.8): Admin sees them, changes the wording and retires them.
const router = express.Router();
router.use(auth, requireAdmin);
router.get('/', listCodes);
router.get('/events', listEvents);
router.get('/weekly', weeklyCounts);
router.post('/', createCode);
router.put('/:code', updateCode);

export default router;
