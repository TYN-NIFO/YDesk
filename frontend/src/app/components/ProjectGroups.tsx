'use client';

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Briefcase, UserPlus, Users } from 'lucide-react';
import Pager, { usePaged } from './ui/Pager';
import { Dialog } from './ui/WorkspaceUI';
import { useGetClientsQuery, useGetProjectsQuery, useGetUsersQuery, useUpdateProjectMutation } from '@/lib/api';

// Groups: one card per project, with the people assigned to it. This is the one place people are put on a project:
// they are then on the project manager's team and can book time on the project. Admin, HR and Finance accounts are not project staff, so they are not listed.

type Member = { _id: string; name: string | null };
type Project = { _id: string; name: string; code?: string | null; active: boolean; clientId?: string | null; manager?: { _id: string; name: string | null } | null; memberIds?: string[]; members?: Member[] };
type Person = { _id: string; name: string; roles?: string[]; role?: string; isActive: boolean };

const LIST = { includeInactive: 'false', limit: 1000 };
const errorText = (error: any, fallback: string) => error?.data?.error || fallback;

function PeopleDialog({ project, people, onClose }: { project: Project; people: Person[]; onClose: () => void }) {
  const [chosen, setChosen] = useState<string[]>(project.memberIds || []);
  const [search, setSearch] = useState('');
  const [save, saving] = useUpdateProjectMutation();
  const known = new Set(people.map(person => person._id));
  // Someone already on the team stays listed so they can be taken off, even if they were deactivated since.
  const leftOver = (project.members || []).filter(member => !known.has(member._id));
  const shown = people.filter(person => person.name.toLowerCase().includes(search.trim().toLowerCase()));
  const toggle = (id: string) => setChosen(list => list.includes(id) ? list.filter(value => value !== id) : [...list, id]);
  const submit = async () => {
    try { await save({ id: project._id, memberIds: chosen }).unwrap(); toast.success('Group saved'); onClose(); }
    catch (error) { toast.error(errorText(error, 'Could not save the group')); }
  };
  return (
    <Dialog title={project.name} description="Tick the people who work on this project. They join the project manager's team and can book time here. Tick nobody to leave the project open to everyone." onClose={onClose} busy={saving.isLoading}>
      <input className="ui-control mb-3" aria-label="Search people" placeholder="Search people" value={search} onChange={event => setSearch(event.target.value)} />
      <ul className="max-h-72 divide-y divide-gray-100 overflow-y-auto rounded-md border border-gray-200" aria-label="People">
        {leftOver.map(member => <li key={member._id}><label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm text-gray-500"><input type="checkbox" className="ui-check !h-5 !w-5" checked={chosen.includes(member._id)} onChange={() => toggle(member._id)} />{member.name || 'Former employee'} (not active)</label></li>)}
        {shown.map(person => <li key={person._id}><label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm text-gray-900"><input type="checkbox" className="ui-check !h-5 !w-5" checked={chosen.includes(person._id)} onChange={() => toggle(person._id)} />{person.name}</label></li>)}
        {shown.length === 0 && leftOver.length === 0 && <li className="px-3 py-3 text-sm text-gray-500">No one found.</li>}
      </ul>
      <div className="mt-4 flex items-center justify-between gap-3">
        <span className="text-sm text-gray-700">{chosen.length ? `${chosen.length} chosen` : 'Open to everyone'}</span>
        <div className="flex gap-3">
          <button type="button" className="ui-button ui-button-secondary" onClick={onClose} disabled={saving.isLoading}>Cancel</button>
          <button type="button" className="ui-button ui-button-primary" onClick={submit} disabled={saving.isLoading}>{saving.isLoading ? 'Saving…' : 'Save group'}</button>
        </div>
      </div>
    </Dialog>
  );
}

export default function ProjectGroups() {
  const projects = useGetProjectsQuery(LIST);
  const clients = useGetClientsQuery({ includeInactive: 'true', limit: 1000 });
  const people = useGetUsersQuery({ status: 'active' });
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Project | null>(null);
  const clientName = useMemo(() => new Map(((clients.data?.items || []) as { _id: string; name: string }[]).map(client => [client._id, client.name])), [clients.data]);
  const employees: Person[] = useMemo(() => [...((people.data || []) as Person[])].filter(person => person.isActive !== false && !(person.roles || []).some(role => ['admin', 'hr', 'finance_manager'].includes(role))).sort((a, b) => a.name.localeCompare(b.name)), [people.data]);
  // Projects that have people come first, so the groups are the first thing seen.
  const rows = ((projects.data?.items || []) as Project[]).filter(project => project.active)
    .sort((a, b) => ((b.members || []).length - (a.members || []).length) || a.name.localeCompare(b.name))
    .filter(project => !search.trim() || `${project.name} ${project.code || ''} ${project.manager?.name || ''} ${(project.members || []).map(member => member.name).join(' ')}`.toLowerCase().includes(search.trim().toLowerCase()));
  const { visible, pager } = usePaged(rows, 12, search);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <input aria-label="Search groups" className="ui-control max-w-xs" placeholder="Search by project or person" value={search} onChange={event => setSearch(event.target.value)} />
        <span className="text-sm text-gray-500">{rows.length} project groups</span>
      </div>
      {projects.isLoading ? <p className="text-sm text-gray-500" role="status">Loading…</p>
        : projects.isError ? <p className="text-sm text-red-600" role="alert">Could not load the groups.</p>
        : rows.length === 0 ? <p className="ui-panel p-6 text-sm text-gray-600">No projects yet. Add them under Clients &amp; projects.</p> : (
        <ul className="grid gap-4 lg:grid-cols-2">{visible.map(project => {
          const members = project.members || [];
          return <li key={project._id} className="ui-panel p-5" aria-label={`${project.name} group`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-base font-semibold text-gray-900"><Briefcase size={16} aria-hidden="true" />{project.name}</h2>
                <p className="mt-1 text-sm text-gray-600">{(project.clientId && clientName.get(project.clientId)) || 'No client'} · Manager: {project.manager?.name || 'not set'}</p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-3 py-1 text-sm font-medium text-blue-800"><Users size={14} aria-hidden="true" />{members.length} {members.length === 1 ? 'member' : 'members'}</span>
            </div>
            {members.length > 0
              ? <ul className="mt-3 flex flex-wrap gap-2" aria-label="Members">{members.map(member => <li key={member._id} className="rounded-full bg-gray-100 px-3 py-1 text-sm text-gray-800">{member.name || 'Former employee'}</li>)}</ul>
              : <p className="mt-3 text-sm text-gray-500">Nobody assigned yet, so every employee can book time here.</p>}
            <div className="mt-4 flex justify-end"><button type="button" className="ui-button ui-button-secondary" onClick={() => setEditing(project)} aria-label={`Add or remove people on ${project.name}`}><UserPlus size={16} />Add or remove people</button></div>
          </li>;
        })}</ul>)}
      <Pager {...pager} label="projects" />
      {editing && <PeopleDialog key={editing._id} project={editing} people={employees} onClose={() => setEditing(null)} />}
    </div>
  );
}
