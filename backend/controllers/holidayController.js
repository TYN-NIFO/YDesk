import mongoose from 'mongoose';
import Holiday from '../models/Holiday.js';
import { createAuditLog } from './authController.js';
import { calendarDayStart, indiaDayKey, parseDateInput } from '../services/leaveDates.js';

// Holidays follow the India calendar: the year and the duplicate check use the India day, not server time.
const indiaDay = (date) => {
    const key = indiaDayKey(date);
    const start = calendarDayStart(key);
    return { year: Number(key.slice(0, 4)), start, end: new Date(start.getTime() + 86400000) };
};

const auditHoliday = (req, action, holiday) => createAuditLog(req.user._id, action, 'HOLIDAY', {
    holidayId: holiday._id,
    name: holiday.name,
    date: holiday.date,
    ipAddress: req.ip,
    userAgent: req.get('User-Agent')
});

/**
 * Get all holidays for a specific year
 * @route GET /api/holidays
 * @access Private
 */
export const getHolidays = async (req, res) => {
    try {
        const { year } = req.query;

        // Default to current year if not provided
        const targetYear = year ? parseInt(year) : new Date().getFullYear();

        const holidays = await Holiday.find({ year: targetYear }).sort({ date: 1 });
        res.json(holidays);
    } catch (error) {
        console.error('Error fetching holidays:', error);
        res.status(500).json({ error: 'Failed to fetch holidays' });
    }
};

/**
 * Create a new holiday
 * @route POST /api/holidays
 * @access Private (Executive only)
 */
export const createHoliday = async (req, res) => {
    try {
        const { date, isFlexi } = req.body;
        const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';

        if (!name || !date) {
            return res.status(400).json({ error: 'Name and date are required' });
        }

        const parsedDate = parseDateInput(date);
        if (Number.isNaN(parsedDate.getTime())) {
            return res.status(400).json({ error: 'Date must be a valid date' });
        }
        const day = indiaDay(parsedDate);
        const year = day.year;

        // Check for duplicate date in the same year
        const existingHoliday = await Holiday.findOne({
            date: { $gte: day.start, $lt: day.end }
        });

        if (existingHoliday) {
            return res.status(400).json({ error: 'A holiday already exists on this date' });
        }

        const holiday = new Holiday({
            name,
            date: parsedDate,
            year,
            isFlexi: isFlexi || false,
            createdBy: req.user._id,
        });

        await holiday.save();
        await auditHoliday(req, 'CREATE_HOLIDAY', holiday);
        res.status(201).json(holiday);
    } catch (error) {
        if (error.code === 11000) {
            return res.status(400).json({ error: 'A holiday already exists on this date' });
        }
        if (error.name === 'ValidationError' || error.name === 'CastError') {
            return res.status(400).json({ error: error.message });
        }
        console.error('Error creating holiday:', error);
        res.status(500).json({ error: 'Failed to create holiday' });
    }
};

/**
 * Update a holiday
 * @route PUT /api/holidays/:id
 * @access Private (Executive only)
 */
export const updateHoliday = async (req, res) => {
    try {
        const { name, date, isFlexi } = req.body;
        const holidayId = req.params.id;

        if (!mongoose.isValidObjectId(holidayId)) {
            return res.status(400).json({ error: 'Invalid holiday id' });
        }

        const holiday = await Holiday.findById(holidayId);

        if (!holiday) {
            return res.status(404).json({ error: 'Holiday not found' });
        }

        // Fix: If holiday was created without createdBy (e.g. initial setup),
        // assign it to the user who is now updating it.
        if (!holiday.createdBy) {
            holiday.createdBy = req.user._id;
        }

        if (name !== undefined) {
            const trimmed = typeof name === 'string' ? name.trim() : '';
            if (!trimmed) return res.status(400).json({ error: 'Name cannot be blank' });
            holiday.name = trimmed;
        }
        if (isFlexi !== undefined) holiday.isFlexi = isFlexi;

        if (date) {
            const parsedDate = parseDateInput(date);
            if (Number.isNaN(parsedDate.getTime())) {
                return res.status(400).json({ error: 'Date must be a valid date' });
            }
            const day = indiaDay(parsedDate);
            const year = day.year;

            // Check for duplicate date if the date is being changed
            const isDateChanged = new Date(holiday.date).getTime() !== parsedDate.getTime();

            if (isDateChanged) {
                const existingHoliday = await Holiday.findOne({
                    _id: { $ne: holidayId },
                    date: { $gte: day.start, $lt: day.end }
                });

                if (existingHoliday) {
                    return res.status(400).json({ error: 'A holiday already exists on this date' });
                }

                holiday.date = parsedDate;
                holiday.year = year;
            }
        }

        await holiday.save();
        await auditHoliday(req, 'UPDATE_HOLIDAY', holiday);
        res.json(holiday);
    } catch (error) {
        if (error.code === 11000) {
            return res.status(400).json({ error: 'A holiday already exists on this date' });
        }
        if (error.name === 'ValidationError' || error.name === 'CastError') {
            return res.status(400).json({ error: error.message });
        }
        console.error('Error updating holiday:', error);
        res.status(500).json({ error: 'Failed to update holiday' });
    }
};

/**
 * Delete a holiday
 * @route DELETE /api/holidays/:id
 * @access Private (Executive only)
 */
export const deleteHoliday = async (req, res) => {
    try {
        const holidayId = req.params.id;
        if (!mongoose.isValidObjectId(holidayId)) {
            return res.status(400).json({ error: 'Invalid holiday id' });
        }
        const holiday = await Holiday.findByIdAndDelete(holidayId);

        if (!holiday) {
            return res.status(404).json({ error: 'Holiday not found' });
        }

        await auditHoliday(req, 'DELETE_HOLIDAY', holiday);

        res.json({ message: 'Holiday deleted successfully' });
    } catch (error) {
        console.error('Error deleting holiday:', error);
        res.status(500).json({ error: 'Failed to delete holiday' });
    }
};
