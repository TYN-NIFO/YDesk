import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.AWS_S3_BUCKET_NAME = 'test-receipts';
process.env.AWS_REGION = 'us-east-1';
process.env.RATE_LIMIT_MAX_REQUESTS = '2000';

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Claim } = await import('../models/Claim.js');
const { validCategories } = await import('../lib/categoryMaster.js');

let database, server, base, employee, subordinate, supervisor, finance;

before(async () => {
  database = await MongoMemoryServer.create({
    instance: { launchTimeout: 60000 },
  });
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  const makeUser = async (role, name, extra = {}) => {
    const user = new User({
      _id: new mongoose.Types.ObjectId(),
      name,
      email: `${name}@example.test`,
      role,
      ...extra,
    });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };

  supervisor = await makeUser('supervisor', 'supervisor-stats');
  employee = await makeUser('employee', 'employee-stats');
  subordinate = await makeUser('employee', 'subordinate-stats', {
    assignedSupervisor1: supervisor._id,
  });
  finance = await makeUser('finance_manager', 'finance-stats');

  const createClaim = (owner, status, amount) =>
    Claim.create({
      employeeId: owner._id,
      createdBy: owner._id,
      businessUnit: 'General',
      category: validCategories[0],
      lineItems: [
        {
          date: new Date('2026-11-29'),
          subCategory: 'Supplies',
          description: 'Claim stats verification item',
          currency: 'INR',
          amount,
          gstTotal: 0,
          amountInINR: amount,
          attachments: [],
        },
      ],
      advances: [],
      grandTotal: amount,
      netPayable: amount,
      status,
    });

  await createClaim(employee, 'submitted', 2694.5);
  await createClaim(employee, 'submitted', 714.05);
  await createClaim(employee, 'finance_approved', 1200);
  await createClaim(employee, 'paid', 3500);
  await createClaim(employee, 'rejected', 450);

  await createClaim(subordinate, 'submitted', 500);
  await createClaim(supervisor, 'paid', 800);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function getStats(user, query = '') {
  const token = generateAccessToken(await User.findById(user._id));
  const response = await fetch(`${base}/api/claims/stats${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('employee stats include amountSummary breakdown for own claims only', async () => {
  const data = await getStats(employee, '?scope=own');

  assert.equal(data.totalClaims, 5);
  assert.equal(data.totalAmount, 8558.55);
  assert.deepEqual(data.amountSummary, {
    totalClaimed: 8558.55,
    awaitingReview: 3408.55,
    approvedByFinance: 1200,
    paid: 3500,
    rejected: 450,
    done: 0,
  });
});

test('supervisor own scope excludes subordinates while default scope includes subordinates', async () => {
  const ownData = await getStats(supervisor, '?scope=own');
  assert.equal(ownData.totalClaims, 1);
  assert.equal(ownData.amountSummary.paid, 800);
  assert.equal(ownData.amountSummary.awaitingReview, 0);

  const teamData = await getStats(supervisor);
  assert.equal(teamData.totalClaims, 2);
  assert.equal(teamData.amountSummary.paid, 800);
  assert.equal(teamData.amountSummary.awaitingReview, 500);
});

test('finance manager stats aggregate amounts across the organization', async () => {
  const orgData = await getStats(finance);
  assert.equal(orgData.totalClaims, 7);
  assert.equal(orgData.totalAmount, 9858.55);
  assert.deepEqual(orgData.amountSummary, {
    totalClaimed: 9858.55,
    awaitingReview: 3908.55,
    approvedByFinance: 1200,
    paid: 4300,
    rejected: 450,
    done: 0,
  });
});
