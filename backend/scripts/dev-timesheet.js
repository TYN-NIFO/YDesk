// Local preview of the timesheet with made-up people and work, in a temporary database that is gone when it stops.
//   npm run dev:timesheet        (set TIMESHEET_PREVIEW_PASSWORD to choose the password for every account)
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.TIMESHEET_ENABLED = 'true';
process.env.RATE_LIMIT_MAX_REQUESTS ||= '5000';
// The first start of the temporary database can take a while on Windows.
const create = MongoMemoryServer.create.bind(MongoMemoryServer);
MongoMemoryServer.create = () => create({ instance: { launchTimeout: 60000 } });
await import('./dev-local.js');
const { createTimesheetDemo } = await import('./demo-data.js');
if (!/^mongodb:\/\/127\.0\.0\.1/.test(mongoose.connection.client.s.url)) throw new Error('The preview only runs on its own temporary database');
const password = process.env.TIMESHEET_PREVIEW_PASSWORD;
const made = await createTimesheetDemo({ password });
console.log(`Timesheet preview ready: ${made.entries} made-up entries for ${made.people} people.`);
if (password) console.log('Every account uses TIMESHEET_PREVIEW_PASSWORD, not the temporary password above.');
