'use client';

import Pager, { usePaged } from '../../components/ui/Pager';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSelector } from 'react-redux';
import { RootState } from '@/lib/store';
import { hasRole } from '@/lib/roles';
import toast from 'react-hot-toast';
import { Briefcase, Plus } from 'lucide-react';
import AuthWrapper from '../../components/AuthWrapper';
import { Dialog, Field, PageHeading } from '../../components/ui/WorkspaceUI';
import CategoryChip from '../../components/CategoryChip';
import CategorySelect from '../../components/CategorySelect';
import { CATEGORIES, categoryOf } from '@/lib/listCategories';
import {
  useGetClientsQuery, useCreateClientMutation, useUpdateClientMutation,
  useGetProjectsQuery, useCreateProjectMutation, useUpdateProjectMutation,
  useGetActivitiesQuery, useCreateActivityMutation, useUpdateActivityMutation, useGetUsersQuery,
} from '@/lib/api';

type Kind = 'clients' | 'projects' | 'activities';
type Item = { _id: string; name: string; code?: string | null; active: boolean; clientId?: string | null; projectId?: string | null; openProjectId?: string | null; managerId?: string | null; manager?: { _id: string; name: string | null }; memberIds?: string[]; members?: { _id: string; name: string | null }[] | null };
type Person = { _id: string; name: string; role: string; roles?: string[]; isActive: boolean };

const TABS: { id: Kind; label: string; singular: string; hint: string }[] = [
  { id: 'clients', label: 'Clients', singular: 'client', hint: 'Who the work is for. Use "TYN-Internal" for internal work.' },
  { id: 'projects', label: 'Projects', singular: 'project', hint: 'What time is booked against. Link a project to its OpenProject project so the Chat bot can map work to it.' },
  { id: 'activities', label: 'Activities', singular: 'activity', hint: 'The kind of work done. An activity with no project is shared by every project.' },
];

const LIST_LIMIT = 1000; // the server's maximum; search and filters below work on the whole list
const NONE: Item[] = [];

const errorText = (error: any, fallback: string) => error?.data?.error || fallback;

function Editor({ kind, item, clients, projects, people, onClose }: { kind: Kind; item: Item | null; clients: Item[]; projects: Item[]; people: Person[]; onClose: () => void }) {
  const tab = TABS.find(entry => entry.id === kind)!;
  const [name, setName] = useState(item?.name || '');
  const [code, setCode] = useState(item?.code || '');
  const [clientId, setClientId] = useState(item?.clientId || '');
  const [projectId, setProjectId] = useState(item?.projectId || '');
  const [openProjectId, setOpenProjectId] = useState(item?.openProjectId || '');
  const [managerId, setManagerId] = useState(item?.managerId || '');
  const [memberIds, setMemberIds] = useState<string[]>(item?.memberIds || []);
  const [memberSearch, setMemberSearch] = useState('');
  const managers = people.filter(person => (person.roles || [person.role]).includes('manager'));
  const employees = people.filter(person => (person.roles || ['employee']).includes('employee'));
  // Anyone already on the team stays visible so they can be removed, even if they were deactivated since.
  const unlisted = (item?.members || []).filter(member => !employees.some(person => person._id === member._id));
  const shown = employees.filter(person => person.name.toLowerCase().includes(memberSearch.trim().toLowerCase()));
  const toggleMember = (id: string) => setMemberIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  const [createClient, creatingClient] = useCreateClientMutation();
  const [updateClient, updatingClient] = useUpdateClientMutation();
  const [createProject, creatingProject] = useCreateProjectMutation();
  const [updateProject, updatingProject] = useUpdateProjectMutation();
  const [createActivity, creatingActivity] = useCreateActivityMutation();
  const [updateActivity, updatingActivity] = useUpdateActivityMutation();
  const busy = [creatingClient, updatingClient, creatingProject, updatingProject, creatingActivity, updatingActivity].some(state => state.isLoading);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const body: Record<string, unknown> = { name: name.trim(), code: code.trim() || null };
    if (kind === 'projects') { body.clientId = clientId || null; body.openProjectId = openProjectId.trim() || null; body.managerId = managerId || null; body.memberIds = memberIds; }
    if (kind === 'activities') body.projectId = projectId || null;
    try {
      if (item) {
        const update = { clients: updateClient, projects: updateProject, activities: updateActivity }[kind];
        await (update as any)({ id: item._id, ...body }).unwrap();
      } else {
        const create = { clients: createClient, projects: createProject, activities: createActivity }[kind];
        await (create as any)(body).unwrap();
      }
      toast.success(`${tab.singular.charAt(0).toUpperCase()}${tab.singular.slice(1)} ${item ? 'updated' : 'added'}`);
      onClose();
    } catch (error) {
      toast.error(errorText(error, `Could not save the ${tab.singular}`));
    }
  };

  return (
    <Dialog title={`${item ? 'Edit' : 'Add'} ${tab.singular}`} description={tab.hint} onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name" htmlFor="md-name" required><input id="md-name" className="ui-control" value={name} onChange={event => setName(event.target.value)} maxLength={120} required /></Field>
        <Field label="Code" htmlFor="md-code" hint="Optional. A short reference such as TYN-HR. If you add one, it must be unique."><input id="md-code" className="ui-control" value={code} onChange={event => setCode(event.target.value)} maxLength={40} /></Field>
        {kind === 'projects' && <>
          <Field label="Client" htmlFor="md-client"><select id="md-client" className="ui-control" value={clientId} onChange={event => setClientId(event.target.value)}>
            <option value="">No client</option>{clients.map(client => <option key={client._id} value={client._id}>{client.name}{client.active ? '' : ' (inactive)'}</option>)}
          </select></Field>
          <Field label="Project manager" htmlFor="md-manager" hint="Optional. A manager. They see this project's progress, their team's daily reports, and approve their team's leave."><select id="md-manager" className="ui-control" value={managerId} onChange={event => setManagerId(event.target.value)}>
            <option value="">No manager</option>
            {item?.managerId && !managers.some(person => person._id === item.managerId) && <option value={item.managerId}>{item.manager?.name || 'Current manager'} (not an active manager)</option>}
            {managers.map(person => <option key={person._id} value={person._id}>{person.name}</option>)}
          </select></Field>
          <Field label={`Team members (${memberIds.length})`} htmlFor="md-member-search" hint="The employees who work on this project. They report to the project manager above.">
            <input id="md-member-search" className="ui-control mb-2" placeholder="Search employees" value={memberSearch} onChange={event => setMemberSearch(event.target.value)} />
            <div className="max-h-48 overflow-y-auto rounded border border-gray-200 divide-y divide-gray-100" role="group" aria-label="Team members">
              {unlisted.map(member => <label key={member._id} className="flex items-center gap-2 px-3 py-2 text-sm text-gray-500"><input type="checkbox" checked={memberIds.includes(member._id)} onChange={() => toggleMember(member._id)} />{member.name || 'Former employee'} (not active)</label>)}
              {shown.map(person => <label key={person._id} className="flex items-center gap-2 px-3 py-2 text-sm text-gray-900"><input type="checkbox" checked={memberIds.includes(person._id)} onChange={() => toggleMember(person._id)} />{person.name}</label>)}
              {shown.length === 0 && unlisted.length === 0 && <p className="px-3 py-2 text-sm text-gray-500">No employees found.</p>}
            </div>
          </Field>
          <Field label="OpenProject project ID" htmlFor="md-op" hint="Optional. One OpenProject project can link to one YDesk project."><input id="md-op" className="ui-control" value={openProjectId} onChange={event => setOpenProjectId(event.target.value)} maxLength={40} /></Field>
        </>}
        {kind === 'activities' && <Field label="Project" htmlFor="md-project" hint="Leave empty to share this activity with every project."><CategorySelect id="md-project" value={projectId} items={projects} emptyLabel="All projects (shared)" placeholder="All projects (shared)" onChange={setProjectId} /></Field>}
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" className="ui-button ui-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="ui-button ui-button-primary" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function ProjectsAdmin() {
  const router = useRouter();
  const isAdmin = hasRole(useSelector((state: RootState) => state.auth.user), 'admin');
  const [kind, setKind] = useState<Kind>('projects');
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [category, setCategory] = useState('');
  const [editing, setEditing] = useState<Item | null>(null);
  const [adding, setAdding] = useState(false);
  // Inactive items are always loaded, so a project still shows the name of a client that was switched off.
  const params = { includeInactive: 'true', limit: LIST_LIMIT };
  const clientsQuery = useGetClientsQuery(params);
  const projectsQuery = useGetProjectsQuery(params);
  const activitiesQuery = useGetActivitiesQuery(params);
  const [updateClient] = useUpdateClientMutation();
  const [updateProject] = useUpdateProjectMutation();
  const [updateActivity] = useUpdateActivityMutation();
  // Only the Projects tab needs the people list (for the manager picker); HR and admins can read it.
  const peopleQuery = useGetUsersQuery({ status: 'active' }, { skip: kind !== 'projects' });
  const people: Person[] = useMemo(() => [...(peopleQuery.data || [])].sort((a: Person, b: Person) => a.name.localeCompare(b.name)), [peopleQuery.data]);

  const clients: Item[] = clientsQuery.data?.items || NONE;
  const projects: Item[] = projectsQuery.data?.items || NONE;
  const activities: Item[] = activitiesQuery.data?.items || NONE;
  const clientName = useMemo(() => new Map(clients.map(client => [client._id, client.name])), [clients]);
  const projectName = useMemo(() => new Map(projects.map(project => [project._id, project.name])), [projects]);
  const tab = TABS.find(entry => entry.id === kind)!;
  const query = { clients: clientsQuery, projects: projectsQuery, activities: activitiesQuery }[kind];
  const all = { clients, projects, activities }[kind] as Item[];
  // Clients are not categorised; projects and activities are grouped by the start of their name.
  const categorised = kind !== 'clients';
  const present = new Set(all.map(row => categoryOf(row).key));
  const rows = all
    .filter(row => showInactive || row.active)
    .filter(row => !search.trim() || `${row.name} ${row.code || ''}`.toLowerCase().includes(search.trim().toLowerCase()))
    .filter(row => !categorised || !category || categoryOf(row).key === category)
    .sort((a, b) => categorised ? (CATEGORIES.findIndex(c => c.key === categoryOf(a).key) - CATEGORIES.findIndex(c => c.key === categoryOf(b).key)) || a.name.localeCompare(b.name) : 0);
  const { visible: pageRows, pager } = usePaged(rows, 20, `${kind}|${search}|${category}|${showInactive}`);
  const truncated = (query.data?.total || 0) > (query.data?.items?.length || 0);

  const [changing, setChanging] = useState<string | null>(null);
  const toggle = async (row: Item) => {
    setChanging(row._id);
    const update = { clients: updateClient, projects: updateProject, activities: updateActivity }[kind] as any;
    try {
      await update({ id: row._id, active: !row.active }).unwrap();
      toast.success(`${row.name} ${row.active ? 'deactivated' : 'activated'}`);
    } catch (error) {
      toast.error(errorText(error, 'Could not change the status'));
    } finally {
      setChanging(null);
    }
  };

  return (
    <div className="ui-page">
      <PageHeading title="Clients, projects and activities" description="The lists that timesheet entries are booked against." icon={Briefcase} onBack={() => router.push(isAdmin ? '/admin' : '/leave-approvals')}
        actions={<button className="ui-button ui-button-primary" onClick={() => setAdding(true)}><Plus size={16} />Add {tab.singular}</button>} />
      <div className="border-b border-gray-200 mb-4">
        <nav className="-mb-px flex gap-6" aria-label="Lists">
          {TABS.map(entry => <button type="button" key={entry.id} onClick={() => { setKind(entry.id); setSearch(''); setCategory(''); }} aria-current={kind === entry.id ? 'page' : undefined}
            className={`ui-tab flex items-center py-2 px-1 border-b-2 font-medium text-sm ${kind === entry.id ? 'border-blue-500 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'}`}>{entry.label}</button>)}
        </nav>
      </div>
      <div className="flex flex-wrap items-center gap-4 mb-4">
        <input aria-label={`Search ${tab.label.toLowerCase()}`} className="ui-control max-w-xs" placeholder={`Search ${tab.label.toLowerCase()}`} value={search} onChange={event => setSearch(event.target.value)} />
        {categorised && <select aria-label="Filter by category" className="ui-control max-w-[11rem]" value={category} onChange={event => setCategory(event.target.value)}>
          <option value="">All categories</option>{CATEGORIES.filter(entry => present.has(entry.key)).map(entry => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
        </select>}
        <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-gray-700"><input type="checkbox" className="h-5 w-5" checked={showInactive} onChange={event => setShowInactive(event.target.checked)} />Show inactive</label>
        <span className="text-sm text-gray-500">{rows.length} shown</span>
      </div>
      {truncated && <p className="text-sm text-amber-700 mb-3" role="status">Showing the first {query.data?.items?.length} of {query.data?.total}. Deactivated items count too.</p>}
      <div className="ui-panel bg-white shadow overflow-x-auto sm:rounded-md">
        {query.isLoading ? <p className="p-6 text-sm text-gray-500">Loading…</p> : query.isError ? <p className="p-6 text-sm text-red-600" role="alert">Could not load the {tab.label.toLowerCase()}.</p> : rows.length === 0 ? <p className="p-6 text-sm text-gray-500">No {tab.label.toLowerCase()} found.</p> : (
          <table className="ui-table ui-table-cards min-w-full divide-y divide-gray-200">
            <thead className="ui-table-head bg-gray-50"><tr>
              <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Name</th>
              {categorised && <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Category</th>}
              <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Code</th>
              {kind === 'projects' && <><th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Client</th><th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Manager</th><th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Team</th><th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">OpenProject</th></>}
              {kind === 'activities' && <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Project</th>}
              <th className="ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
              <th className="ui-table-th px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
            </tr></thead>
            <tbody className="bg-white divide-y divide-gray-200">{pageRows.map(row => (
              <tr key={row._id} className={row.active ? '' : 'opacity-60'}>
                <td data-label="Name" className="ui-table-td px-6 py-3 text-sm font-medium text-gray-900">{row.name}</td>
                {categorised && <td data-label="Category" className="ui-table-td px-6 py-3 text-sm"><CategoryChip item={row} /></td>}
                <td data-label="Code" className="ui-table-td px-6 py-3 text-sm text-gray-600">{row.code || '—'}</td>
                {kind === 'projects' && <><td data-label="Client" className="ui-table-td px-6 py-3 text-sm text-gray-600">{(row.clientId && clientName.get(row.clientId)) || '—'}</td><td data-label="Manager" className="ui-table-td px-6 py-3 text-sm">{row.manager ? <span className="text-gray-900">{row.manager.name || 'Unknown'}</span> : <span className="text-amber-600">Not assigned</span>}</td><td data-label="Team" className="ui-table-td px-6 py-3 text-sm text-gray-600" title={(row.members || []).map(member => member.name).filter(Boolean).join(", ")}>{(row.memberIds || []).length ? `${row.memberIds!.length} people` : "—"}</td><td data-label="OpenProject" className="ui-table-td px-6 py-3 text-sm text-gray-600">{row.openProjectId || '—'}</td></>}
                {kind === 'activities' && <td data-label="Project" className="ui-table-td px-6 py-3 text-sm text-gray-600">{row.projectId ? (projectName.get(row.projectId) || '—') : 'All projects'}</td>}
                <td data-label="Status" className="ui-table-td px-6 py-3 text-sm">{row.active ? 'Active' : 'Inactive'}</td>
                <td data-label="Actions" className="ui-table-td px-6 py-3 text-sm text-right whitespace-nowrap"><div>
                  <button className="ui-button ui-button-secondary mr-2" onClick={() => setEditing(row)}>Edit</button>
                  <button className="ui-button ui-button-secondary" disabled={changing === row._id} onClick={() => toggle(row)}>{row.active ? 'Deactivate' : 'Activate'}</button>
                </div></td>
              </tr>))}</tbody>
          </table>)}
      </div>
      <Pager {...pager} label={tab.label.toLowerCase()} />
      {(adding || editing) && <Editor key={editing?._id || 'new'} kind={kind} item={editing} clients={clients.filter(client => client.active || client._id === editing?.clientId)} projects={projects.filter(project => project.active || project._id === editing?.projectId)} people={people} onClose={() => { setAdding(false); setEditing(null); }} />}
    </div>
  );
}

export default function ProjectsAdminPage() {
  return <AuthWrapper allowedRoles={['hr', 'admin']}><ProjectsAdmin /></AuthWrapper>;
}
