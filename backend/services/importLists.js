import mongoose from 'mongoose';
import Client from '../models/Client.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';

// Loads clients, projects and activities from plain data. Safe to run again.
// Items are matched by code, or by name when they have none. An activity without a code is matched by
// name *within its project*, because names such as "Development" repeat across projects.
// A link that can't be resolved skips the item: guessing would share an activity with every project.

const text = value => String(value ?? '').trim();

export async function importLists(data, { dryRun = false } = {}) {
  const counts = {};
  const warnings = [];
  const tally = (kind, result) => {
    counts[kind] ||= { created: 0, updated: 0, skipped: 0 };
    counts[kind][result] += 1;
  };
  const skip = (kind, reason) => { tally(kind, 'skipped'); warnings.push(`${kind}: ${reason}`); };

  const save = async (Model, kind, entry, links = {}) => {
    const name = text(entry.name);
    const code = text(entry.code);
    if (!name) { skip(kind, 'skipped an entry without a name'); return null; }
    // "active" is only touched when the file says so, so a re-run never revives something an admin switched off.
    const values = { name, ...links, ...(typeof entry.active === 'boolean' ? { active: entry.active } : {}) };
    // Checked up front, in dry runs too, so one bad row is skipped instead of stopping the import half-way.
    const invalid = new Model({ ...values, code: code || null }).validateSync();
    if (invalid) { skip(kind, `skipped "${name}": ${invalid.message}`); return null; }
    // Without a code, match by name alone, so an item an admin has since given a code is still found.
    const key = code ? { code } : { name, ...(kind === 'activities' ? { projectId: links.projectId ?? null } : {}) };
    const matches = await Model.find(key).limit(2);
    if (matches.length > 1) { skip(kind, `skipped "${name}": the name matches more than one item; give it a code in the file`); return null; }
    const existing = matches[0];
    if (dryRun) {
      tally(kind, existing ? 'updated' : 'created');
      return existing || { _id: new mongoose.Types.ObjectId() };
    }
    try {
      const saved = existing
        ? await Model.findByIdAndUpdate(existing._id, { $set: values }, { new: true, runValidators: true })
        : await Model.create({ ...values, code: code || null });
      tally(kind, existing ? 'updated' : 'created');
      return saved;
    } catch (error) {
      skip(kind, `skipped "${name}": ${error.message}`);
      return null;
    }
  };

  // Finds what an item points to, by code first and then by name: in this file, then in the database.
  const makeLookup = (Model) => {
    const byCode = new Map();
    const byName = new Map();
    return {
      add(entry, saved) {
        if (text(entry.code)) byCode.set(text(entry.code), saved);
        const name = text(entry.name);
        byName.set(name, [...(byName.get(name) || []).filter(item => String(item._id) !== String(saved._id)), saved]);
      },
      async find(reference) {
        const key = text(reference);
        const coded = byCode.get(key) || await Model.findOne({ code: key });
        if (coded) return { item: coded };
        const named = byName.get(key) || await Model.find({ name: key }).limit(2);
        if (named.length > 1) return { problem: `"${key}" matches more than one item; use its code` };
        return named.length ? { item: named[0] } : { problem: `"${key}" was not found` };
      }
    };
  };

  const clients = makeLookup(Client);
  for (const entry of data.clients || []) {
    const saved = await save(Client, 'clients', entry);
    if (saved) clients.add(entry, saved);
  }

  const projects = makeLookup(Project);
  for (const entry of data.projects || []) {
    const links = {};
    if (text(entry.client)) {
      const { item, problem } = await clients.find(entry.client);
      // A project without its client is still usable; an admin can set the client later.
      if (item) links.clientId = item._id; else warnings.push(`projects: "${text(entry.name)}" was loaded without a client: ${problem}`);
    }
    const saved = await save(Project, 'projects', entry, links);
    if (saved) projects.add(entry, saved);
  }

  for (const entry of data.activities || []) {
    const links = {};
    if (text(entry.project)) {
      const { item, problem } = await projects.find(entry.project);
      if (!item) { skip('activities', `skipped "${text(entry.name)}": project ${problem}`); continue; }
      links.projectId = item._id;
    }
    await save(Activity, 'activities', entry, links);
  }

  return { counts, warnings };
}
