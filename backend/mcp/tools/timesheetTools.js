import { z } from 'zod';
import { ok, handle } from './result.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Day in YYYY-MM-DD (India time)');
const plain = value => String(value || '').trim().toLowerCase();

// Finds one item by exact name or code, then by part of the name. Never guesses between several.
function pick(items, text, kind) {
  const exact = items.filter(item => plain(item.name) === plain(text) || (item.code && plain(item.code) === plain(text)));
  const matches = exact.length ? exact : items.filter(item => plain(item.name).includes(plain(text)));
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw new Error(`No ${kind} matches "${text}". Use list_timesheet_projects to see what is available.`);
  throw new Error(`Several match "${text}": ${matches.slice(0, 10).map(item => item.name).join(', ')}. Ask the user which ${kind} they mean.`);
}

export function registerTimesheetTools(server, { api }) {
  const projects = async () => (await api.request('/api/projects?mine=true&limit=1000')).items;
  const activities = async (projectId) => (await api.request(`/api/activities?limit=1000&projectId=${projectId}`)).items;

  server.registerTool('list_timesheet_projects', {
    description: 'List the projects the signed-in user can log time on. Give a project to list its activities.',
    inputSchema: { project: z.string().optional().describe('Project name or code, to list its activities') }
  }, handle('Could not list projects', async ({ project }) => {
    const list = await projects();
    if (!project) return ok(list.length ? `Projects:\n${list.map(item => `- ${item.name}${item.code ? ` (${item.code})` : ''}`).join('\n')}` : 'No projects are available.');
    const chosen = pick(list, project, 'project');
    const rows = await activities(chosen._id);
    return ok(`Activities for ${chosen.name}:\n${rows.map(item => `- ${item.name}`).join('\n') || '(none)'}`);
  }));

  server.registerTool('get_my_timesheet', {
    description: 'Show the signed-in user\'s own timesheet entries for a range of days (default: the last 7 days).',
    inputSchema: { from: day.optional(), to: day.optional() }
  }, handle('Could not load the timesheet', async ({ from, to }) => {
    const data = await api.request(`/api/timesheets?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) })}`);
    if (!data.items.length) return ok(`Nothing is logged from ${data.from} to ${data.to}.`);
    return ok(`${data.from} to ${data.to}\n${data.items.map(item => `- ${item.date} | ${item.project?.name} / ${item.activity?.name} | ${item.hours} h | ${item.description}`).join('\n')}\nTotals: ${Object.entries(data.totals).map(([date, hours]) => `${date}: ${hours} h`).join(', ')}`);
  }));

  server.registerTool('log_time', {
    description: 'Log hours on the signed-in user\'s own timesheet. ALWAYS call first with confirm=false to get a preview, show it to the user, and call again with confirm=true only after they agree.',
    inputSchema: {
      date: day, project: z.string().describe('Project name or code'), activity: z.string().describe('Activity name or code'),
      hours: z.number().positive().max(24), description: z.string().min(1).max(1000).describe('What was done'),
      taskRef: z.string().max(40).optional().describe('Optional task number'), confirm: z.boolean().default(false).describe('false previews, true saves')
    }
  }, handle('Could not log the time', async ({ date, project, activity, hours, description, taskRef, confirm }) => {
    const chosen = pick(await projects(), project, 'project');
    const work = pick(await activities(chosen._id), activity, 'activity');
    const line = `${date} | ${chosen.name} / ${work.name} | ${hours} h | ${description}`;
    if (!confirm) return ok(`Preview, nothing is saved yet:\n${line}\nAsk the user to confirm, then call log_time again with confirm=true.`);
    await api.request('/api/timesheets', { method: 'POST', json: { date, projectId: chosen._id, activityId: work._id, hours, description, ...(taskRef ? { taskRef } : {}) } });
    return ok(`Saved:\n${line}`);
  }));

  server.registerTool('set_daily_status', {
    description: 'Set the signed-in user\'s plan and blockers for the day (shown as "Plan and blockers" in YDesk): what is next and what is blocking them. Work done comes from the timesheet. Fields left out keep their current text. Confirm the text with the user first.',
    inputSchema: { date: day, next: z.string().max(1000).optional().describe('What is planned next'), blocker: z.string().max(1000).optional().describe('What is blocking them; empty text clears it') }
  }, handle('Could not save the status', async ({ date, next, blocker }) => {
    const { status } = await api.request(`/api/worklog/status?date=${date}`);
    await api.request('/api/worklog/status', { method: 'PUT', json: { date, next: next ?? status?.next ?? '', blocker: blocker ?? status?.blocker ?? '', blockerProjectId: status?.blockerProjectId || null } });
    return ok(`Plan and blockers saved for ${date}.`);
  }));
}
