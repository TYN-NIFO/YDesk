import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { importLists } from '../services/importLists.js';
import Client from '../models/Client.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';

let database;
before(async () => { database = await MongoMemoryServer.create(); await mongoose.connect(database.getUri()); await Promise.all([Client.init(), Project.init(), Activity.init()]); });
after(async () => { await mongoose.disconnect(); await database?.stop(); });
beforeEach(() => Promise.all([Client, Project, Activity].map(Model => Model.deleteMany({}))));

const data = {
  clients: [{ name: 'Acme' }],
  projects: [{ name: 'Alpha', code: 'A', client: 'Acme' }, { name: 'Beta', code: 'B' }, { name: 'No code' }],
  activities: [
    { name: 'Development', project: 'A' }, { name: 'Development', project: 'B' }, { name: 'Development' },
    { name: 'Private', project: 'No code' }, { name: 'Lost', project: 'Missing' }
  ]
};
const links = async () => (await Activity.find().populate('projectId').sort({ createdAt: 1 })).map(item => `${item.name}:${item.projectId?.name || 'shared'}`).sort();

test('activities with the same name stay separate per project and never become shared by accident', async () => {
  const { counts, warnings } = await importLists(data);
  assert.deepEqual(await links(), ['Development:Alpha', 'Development:Beta', 'Development:shared', 'Private:No code']);
  assert.deepEqual(counts.activities, { created: 4, updated: 0, skipped: 1 });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Lost.*Missing.*not found/);
  assert.ok((await Project.findOne({ code: 'A' })).clientId, 'a client without a code is found by name');
});

test('running it again changes nothing and does not revive what an admin switched off', async () => {
  await importLists(data);
  await Project.updateOne({ code: 'A' }, { active: false });
  const { counts } = await importLists(data);
  assert.deepEqual(counts.projects, { created: 0, updated: 3, skipped: 0 });
  assert.deepEqual(counts.activities, { created: 0, updated: 4, skipped: 1 });
  assert.equal((await Project.findOne({ code: 'A' })).active, false);
});

test('a dry run reports the same counts and writes nothing', async () => {
  const dry = await importLists(data, { dryRun: true });
  assert.equal(await Project.countDocuments() + await Activity.countDocuments() + await Client.countDocuments(), 0);
  assert.deepEqual(dry.counts, (await importLists(data)).counts);
});

test('an ambiguous project name is skipped instead of guessed', async () => {
  const { warnings } = await importLists({ projects: [{ name: 'Same', code: 'S1' }, { name: 'Same', code: 'S2' }], activities: [{ name: 'Task', project: 'Same' }] });
  assert.equal(await Activity.countDocuments(), 0);
  assert.match(warnings[0], /more than one/);
});
