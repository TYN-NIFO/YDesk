import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
const { app } = await import('../server.js');
const { createRoleAccounts } = await import('./demo-data.js');
const database = await MongoMemoryServer.create();
await mongoose.connect(database.getUri());
const password = process.env.PREVIEW_PASSWORD || crypto.randomBytes(12).toString('base64url');
if (password.length < 12) throw new Error('PREVIEW_PASSWORD must contain at least 12 characters');
await createRoleAccounts(password);
const server = app.listen(5000, '127.0.0.1', () => {
  console.log('Isolated preview API: http://127.0.0.1:5000');
  console.log('Preview accounts: employee@example.test, manager@example.test, hr@example.test, admin@example.test, finance_manager@example.test');
  console.log(`Temporary preview password: ${password}`);
  console.log('Preview records are temporary; cloud storage and email are not configured.');
});
async function stop() {
  await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  await database.stop();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
