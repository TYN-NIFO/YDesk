// Fills a STAGING database with the same made-up people, projects and timesheets as the local preview.
//
//   STAGING=true MONGODB_URI=<staging database> STAGING_SEED_PASSWORD=<12+ characters> node scripts/seed-staging.js [--reset]
//
// It refuses to run unless all of these hold, so it cannot touch the live database:
//   1. STAGING=true is set.
//   2. The database name contains "staging" (e.g. ydesk-staging). Not "test": that is MongoDB's default name, and the live database uses it.
//   3. Every account already in it is a made-up @example.test one (a real person's account means it is not staging).
// It never reads backend/.env: the database address must be given on the command line or in the service's settings.
// --reset empties the staging database first, for a fresh start.
import mongoose from 'mongoose';
import { createRoleAccounts, createTimesheetDemo } from './demo-data.js';

const fail = message => { console.error(`Not seeding: ${message}`); process.exit(1); };
const reset = process.argv.includes('--reset');
const password = process.env.STAGING_SEED_PASSWORD || '';

if (process.env.STAGING !== 'true') fail('STAGING=true is not set.');
if (!process.env.MONGODB_URI) fail('MONGODB_URI (the staging database) is not set.');
if (password.length < 12) fail('STAGING_SEED_PASSWORD must have at least 12 characters.');

await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
if (!/staging/i.test(db.databaseName)) fail(`the database is called "${db.databaseName}"; a staging database name must contain "staging", e.g. ydesk-staging.`);

const users = db.collection('users');
const real = await users.countDocuments({ email: { $not: /@example\.test$/i } });
if (real > 0) fail(`the database holds ${real} account(s) that are not @example.test, so it looks like real data.`);

if (reset) {
  await db.dropDatabase();
  console.log(`Emptied ${db.databaseName}.`);
} else if (await users.countDocuments() > 0) {
  fail(`${db.databaseName} already has test data. Run again with --reset to start fresh.`);
}

await createRoleAccounts(password);
const made = await createTimesheetDemo({ password });
console.log(`Staging ready in ${db.databaseName}: ${made.entries} made-up entries for ${made.people} people.`);
console.log('Sign in as employee@, manager@, hr@, finance_manager@ or admin@example.test with STAGING_SEED_PASSWORD.');
await mongoose.disconnect();
// Some imported services keep timers running; the seed is finished, so leave now.
process.exit(0);
