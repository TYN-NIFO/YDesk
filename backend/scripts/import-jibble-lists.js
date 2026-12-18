// Loads clients, projects and activities from a JSON file (for example an export of the Jibble lists).
// Safe to run again: items are matched by code, or by name when they have none, and updated.
//
//   node scripts/import-jibble-lists.js <file.json> [--dry-run] [--allow-remote]
//
// File format:
//   ("code" is optional; "client" and "project" accept a code or a name)
//   { "clients":    [{ "name", "code", "active" }],
//     "projects":   [{ "name", "code", "active", "client": "<client code or name>" }],
//     "activities": [{ "name", "code", "active", "project": "<project code or name>" }] }   // omit "project" for shared
//
// The database comes from MONGODB_URI. Anything that is not on this machine needs --allow-remote.
import fs from 'node:fs';
import mongoose from 'mongoose';
import { importLists } from '../services/importLists.js';

const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith('--'));
const dryRun = args.includes('--dry-run');
const uri = process.env.MONGODB_URI;

if (!file) { console.error('Usage: node scripts/import-jibble-lists.js <file.json> [--dry-run] [--allow-remote]'); process.exit(1); }
if (!uri) { console.error('Set MONGODB_URI first (it is not read from .env on purpose).'); process.exit(1); }
const isLocal = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri);
if (!isLocal && !args.includes('--allow-remote')) {
  console.error(`REFUSING to import: "${uri.replace(/\/\/[^@/]*@/, '//***@')}" is not a local database. Add --allow-remote if that is intended.`);
  process.exit(1);
}

let data;
try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { console.error(`Could not read ${file}: ${error.message}`); process.exit(1); }

try {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  console.log(`${dryRun ? 'DRY RUN against' : 'Importing into'} ${mongoose.connection.host}/${mongoose.connection.name}`);
  const { counts, warnings } = await importLists(data, { dryRun });
  for (const [kind, result] of Object.entries(counts)) console.log(`${kind}: ${result.created} created, ${result.updated} updated, ${result.skipped} skipped`);
  for (const warning of warnings) console.warn(`WARNING ${warning}`);
} catch (error) {
  console.error('Import failed:', error.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
