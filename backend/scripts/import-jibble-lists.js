// Loads clients, projects and activities from a JSON file (for example an export of the Jibble lists).
// Safe to run again: items are matched by code and updated, never duplicated.
//
//   node scripts/import-jibble-lists.js <file.json> [--dry-run] [--allow-remote]
//
// File format:
//   ("code" is optional; an item without one is matched by name)
//   { "clients":    [{ "name", "code", "active" }],
//     "projects":   [{ "name", "code", "active", "client": "<client code>" }],
//     "activities": [{ "name", "code", "active", "project": "<project code>" }] }   // omit "project" for shared
//
// The database comes from MONGODB_URI. Anything that is not on this machine needs --allow-remote.
import fs from 'node:fs';
import mongoose from 'mongoose';
import Client from '../models/Client.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';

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

const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const counts = {};
const warnings = [];
const tally = (kind, result) => { counts[kind] = counts[kind] || { created: 0, updated: 0 }; counts[kind][result] += 1; };

const upsert = async (Model, kind, entry, extra = {}) => {
  const code = String(entry.code || '').trim();
  const name = String(entry.name || '').trim();
  if (!name) { warnings.push(`${kind}: skipped an entry without a name`); return null; }
  // Match by code when there is one, otherwise by name.
  const key = code ? { code } : { name, code: null };
  const values = { name, active: entry.active !== false, ...(code ? {} : { code: null }), ...extra };
  const existing = await Model.findOne(key);
  if (dryRun) { tally(kind, existing ? 'updated' : 'created'); return existing || { _id: null }; }
  const saved = await Model.findOneAndUpdate(key, { $set: values, ...(code ? { $setOnInsert: { code } } : {}) }, { upsert: true, new: true, runValidators: true });
  tally(kind, existing ? 'updated' : 'created');
  return saved;
};

await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
console.log(`${dryRun ? 'DRY RUN against' : 'Importing into'} ${mongoose.connection.host}/${mongoose.connection.name}`);

const clientByCode = new Map();
for (const entry of data.clients || []) {
  const saved = await upsert(Client, 'clients', entry);
  if (saved) clientByCode.set(String(entry.code).trim(), saved);
}

const projectByCode = new Map();
for (const entry of data.projects || []) {
  const extra = {};
  if (entry.client) {
    const client = clientByCode.get(String(entry.client).trim()) || await Client.findOne({ code: String(entry.client).trim() });
    if (client) extra.clientId = client._id; else warnings.push(`projects: ${entry.code} points to unknown client "${entry.client}"`);
  }
  const saved = await upsert(Project, 'projects', entry, extra);
  if (saved) projectByCode.set(String(entry.code).trim(), saved);
}

for (const entry of data.activities || []) {
  const extra = {};
  if (entry.project) {
    const project = projectByCode.get(String(entry.project).trim()) || await Project.findOne({ code: String(entry.project).trim() });
    if (project) extra.projectId = project._id; else warnings.push(`activities: ${entry.code} points to unknown project "${entry.project}"`);
  }
  await upsert(Activity, 'activities', entry, extra);
}

for (const [kind, result] of Object.entries(counts)) console.log(`${kind}: ${result.created} created, ${result.updated} updated`);
for (const warning of warnings) console.warn(`WARNING ${warning}`);
await mongoose.disconnect();
