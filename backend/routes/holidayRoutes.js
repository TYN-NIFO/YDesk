import express from 'express';
import {
    getHolidays,
    createHoliday,
    updateHoliday,
    deleteHoliday
} from '../controllers/holidayController.js';
import { auth } from '../middleware/auth.js';
import { rbac } from '../middleware/rbac.js';

const router = express.Router();

// Publicly readable for all authenticated users
router.get('/', auth, getHolidays);

// HR and admins keep the holiday list. Every calendar reads this one list, so a change shows everywhere.
router.post('/', auth, rbac(['hr', 'admin']), createHoliday);
router.put('/:id', auth, rbac(['hr', 'admin']), updateHoliday);
router.delete('/:id', auth, rbac(['hr', 'admin']), deleteHoliday);

export default router;
