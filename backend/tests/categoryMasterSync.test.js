// The claim form (frontend) and the server must offer and accept the same categories and subcategories,
// otherwise saving the policy from the Policy screen silently changes what the server accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { categoryMaster } from '../lib/categoryMaster.js';

test('server and website category lists are identical', () => {
  const src = fs.readFileSync(new URL('../../frontend/src/lib/categoryMaster.ts', import.meta.url), 'utf8');
  const start = src.indexOf('export const categoryMaster: Category[] =');
  const end = src.indexOf('export const lineItemTypes');
  const literal = src.slice(start, end).replace('export const categoryMaster: Category[] =', '').trim().replace(/;$/, '');
  const website = JSON.parse(literal);
  const shape = list => list.map(category => ({ name: category.name, subCategories: category.subCategories.map(sub => sub.name) }));
  assert.deepEqual(shape(website), shape(categoryMaster));
});
