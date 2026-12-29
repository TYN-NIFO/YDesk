'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useDispatch, useSelector } from 'react-redux';
import { LayoutDashboard, CalendarDays, FilePlus2, ShieldCheck, Clock, Settings, LogOut, Users, UserCheck, BarChart3, Briefcase, ClipboardList, Receipt, AlertTriangle } from 'lucide-react';
import { RootState } from '@/lib/store';
import { useGetTimesheetStatusQuery } from '@/lib/api';
import authService from '@/lib/authService';
import { setWorkspace } from '@/lib/slices/authSlice';
import { hasRole, homeFor, roleLabels, workspacesOf, workspacesForPath, WORKSPACE_LABELS, Workspace } from '@/lib/roles';
import { useGetProjectProgressListQuery } from '@/lib/api';

// Where each workspace opens.
const LANDING: Record<Workspace, string> = { me: '/employee', manager: '/manager', hr: '/leave-approvals', finance_manager: '/finance', admin: '/admin' };

// The workspace chosen in this browser tab, kept across reloads and typed addresses (per person, so a different sign-in starts fresh).
const savedKey = (userId: string) => `ydesk.workspace.${userId}`;
const readSaved = (userId: string) => { try { return sessionStorage.getItem(savedKey(userId)); } catch { return null; } };
const writeSaved = (userId: string, space: Workspace) => { try { sessionStorage.setItem(savedKey(userId), space); } catch { /* storage unavailable */ } };

export default function TopNav() {
  const { user, isAuthenticated, workspace } = useSelector((state: RootState) => state.auth);
  const dispatch = useDispatch();
  const pathname = usePathname();
  const router = useRouter();
  // HR, finance and admin see every project; anyone else gets the Projects link only when they manage a project.
  const seesAll = hasRole(user, 'admin', 'hr', 'finance_manager');
  const managed = useGetProjectProgressListQuery({}, { skip: !user || !isAuthenticated || seesAll });
  const showProjects = seesAll || (managed.data?.items?.length ?? 0) > 0;
  // The timesheet link shows only once the server has switched the timesheet on.
  const { data: timesheet } = useGetTimesheetStatusQuery(undefined, { skip: !isAuthenticated });
  const available = workspacesOf(user);
  const current: Workspace = (available as string[]).includes(workspace) ? (workspace as Workspace) : 'me';

  // After a workspace button is clicked, the old page is still showing until the navigation finishes; don't let it switch the menu back.
  const leaving = useRef<string | null>(null);
  // The workspace saved in this tab is picked up once, on the first page shown after a full load.
  const restored = useRef(false);
  const userId = user?._id;

  // Opening a page that belongs to another of the person's workspaces (a link, a bookmark) switches the menu to it.
  // A page shared by several workspaces keeps the one the person chose; only a page that isn't theirs falls back to its first owner.
  useEffect(() => {
    if (!userId) return;
    if (leaving.current !== null) {
      if (pathname === leaving.current) return;
      leaving.current = null;
    }
    const switchTo = (space: Workspace) => { writeSaved(userId, space); dispatch(setWorkspace(space)); };
    const owners = workspacesForPath(pathname).filter(space => available.includes(space));
    const saved = readSaved(userId) as Workspace | null;
    const remembered = saved && available.includes(saved) ? saved : null;
    if (!restored.current) {
      restored.current = true;
      if (remembered && remembered !== current && (!owners.length || owners.includes(remembered))) {
        dispatch(setWorkspace(remembered));
        return;
      }
    }
    if (owners.length && !owners.includes(current)) switchTo(remembered && owners.includes(remembered) ? remembered : owners[0]);
  }, [pathname, userId, available, current, dispatch]);

  if (!user || !isAuthenticated) return <a className="skip-link" href="#main-content">Skip to content</a>;

  // Everyone has My workspace: their own expenses, leave, feedback and timesheet. Each extra role adds a workspace for its duties.
  const links = {
    me: [
      { href: '/employee', label: 'Overview', icon: LayoutDashboard },
      { href: '/submit-claim', label: 'New expense', icon: FilePlus2 },
      { href: '/leave-dashboard', label: 'Time off', icon: CalendarDays },
      { href: '/feedback', label: 'Feedback', icon: ShieldCheck },
      ...(timesheet?.enabled ? [{ href: '/timesheet', label: 'Timesheet', icon: Clock }] : [])
    ],
    // Managers approve their team's leave first, then the final approver decides.
    manager: [
      { href: '/manager', label: 'Overview', icon: LayoutDashboard },
      { href: '/leave-approvals', label: 'Leave approvals', icon: CalendarDays },
      ...(timesheet?.enabled ? [{ href: '/team', label: 'Team', icon: UserCheck }] : []),
      { href: '/team/reports', label: 'Team reports', icon: ClipboardList },
      { href: '/timesheet/overview', label: 'Team timesheets', icon: Clock },
      ...(showProjects ? [{ href: '/projects', label: 'Projects', icon: Briefcase }] : [])
    ],
    hr: [
      { href: '/leave-approvals', label: 'Leave approvals', icon: CalendarDays },
      { href: '/admin/users', label: 'People', icon: Users },
      { href: '/admin/holidays', label: 'Holidays', icon: CalendarDays },
      ...(showProjects ? [{ href: '/admin/projects', label: 'Clients & projects', icon: ClipboardList }, { href: '/projects', label: 'Projects', icon: Briefcase }] : []),
      ...(timesheet?.enabled ? [{ href: '/timesheet/overview', label: 'Timesheets', icon: Clock }, { href: '/team', label: 'Team', icon: UserCheck }, { href: '/team/reports', label: 'Team reports', icon: ClipboardList }, { href: '/insights', label: 'Insights', icon: BarChart3 }] : [])
    ],
    finance_manager: [
      { href: '/finance', label: 'Claims', icon: Receipt },
      { href: '/timesheet/overview', label: 'Timesheets', icon: Clock },
      { href: '/team/reports', label: 'Team reports', icon: ClipboardList },
      ...(showProjects ? [{ href: '/projects', label: 'Projects', icon: Briefcase }] : [])
    ],
    admin: [
      { href: '/admin', label: 'Dashboard', icon: LayoutDashboard },
      { href: '/admin/users', label: 'People', icon: Users },
      { href: '/leave-approvals', label: 'Leave', icon: CalendarDays },
      { href: '/admin/holidays', label: 'Holidays', icon: CalendarDays },
      { href: '/timesheet/overview', label: 'Timesheets', icon: Clock },
      ...(timesheet?.enabled ? [{ href: '/team', label: 'Team', icon: UserCheck }, { href: '/insights', label: 'Insights', icon: BarChart3 }, { href: '/admin/timesheet', label: 'Timesheet admin', icon: Settings }] : []),
      ...(showProjects ? [{ href: '/projects', label: 'Projects', icon: Briefcase }] : [])
    ]
  }[current];
  const isActive = (href: string) => pathname === href || (href === '/leave-dashboard' && pathname === '/submit-leave');
  const choose = (space: Workspace) => {
    writeSaved(user._id, space);
    if (LANDING[space] !== pathname) leaving.current = pathname;
    dispatch(setWorkspace(space));
    router.push(LANDING[space]);
  };
  return (
    <header className="workspace-header">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <div className="workspace-topbar">
        <Link href={homeFor(user)} className="desk-brand" aria-label="YDesk home"><span className="desk-emblem small">y<span /></span><span>YDesk<small>The Yellow Network</small></span></Link>
        {available.length > 1 && (
          <div className="workspace-switcher" role="group" aria-label="Workspace">
            {available.map(space => (
              <button key={space} type="button" onClick={() => choose(space)} aria-pressed={space === current}>{WORKSPACE_LABELS[space]}</button>
            ))}
          </div>
        )}
        <div className="workspace-account"><div className="account-avatar" aria-hidden="true">{user.name.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase()}</div><div className="account-name"><span>{user.name}</span><small>{roleLabels(user)}</small></div><Link href="/settings" className="icon-button" aria-label="Account settings"><Settings size={19} /></Link><button className="icon-button" aria-label="Sign out of all sessions" title="Sign out of all sessions" onClick={async () => { await authService.logout(); router.replace('/login'); }}><LogOut size={19} /></button></div>
      </div>
      <nav className="workspace-navigation" aria-label="Main navigation">{links.map(link => <Link key={link.href} href={link.href} className={isActive(link.href) ? 'active' : ''} aria-current={isActive(link.href) ? 'page' : undefined}><link.icon size={17} strokeWidth={1.8} />{link.label}</Link>)}</nav>
    </header>
  );
}
