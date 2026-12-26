// Merge people who have two accounts (an employee login and a role login) into one account with several roles.
//
//   node scripts/merge-accounts.js pairs.csv            (dry run: shows what would move, changes nothing)
//   node scripts/merge-accounts.js pairs.csv --apply    (does it)
//
// pairs.csv has one pair per line:  employeeEmail,roleEmail
// The employee account is kept. Its leave, claims, time entries, projects and history stay, and it gains the role
// account's roles. The role account is deactivated (kept for the record, cannot sign in). The pairs are never guessed.
import fs from 'node:fs';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { mergeAccounts, parsePairs } from '../services/accountMerge.js';

dotenv.config();
const [file, ...flags] = process.argv.slice(2);
const apply = flags.includes('--apply');
if (!file || !fs.existsSync(file)) {
  console.error('Usage: node scripts/merge-accounts.js pairs.csv [--apply]   (one "employeeEmail,roleEmail" per line)');
  process.exit(1);
}
const pairs = parsePairs(fs.readFileSync(file, 'utf8'));
if (!pairs.length) { console.error('No pairs found in the file.'); process.exit(1); }

await mongoose.connect(process.env.MONGODB_URI);
let failed = 0;
try {
  console.log(apply ? `MERGING ${pairs.length} pair(s)` : `DRY RUN for ${pairs.length} pair(s): nothing is changed`);
  for (const { employeeEmail, roleEmail } of pairs) {
    const result = await mergeAccounts(employeeEmail, roleEmail, { apply });
    console.log(`\n${employeeEmail}  <-  ${roleEmail}: ${result.status}`);
    for (const [name, count] of Object.entries(result.moved)) if (count) console.log(`  ${apply ? 'moved' : 'would move'} ${count} x ${name}`);
    if (result.roles) console.log(`  roles after: ${result.roles.join(', ')}`);
    for (const note of result.notes) console.log(`  note: ${note}`);
    if (result.status === 'error') failed++;
  }
  if (!apply) console.log('\nRun again with --apply to do it.');
} finally {
  await mongoose.disconnect();
}
process.exit(failed ? 2 : 0);
