'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useDispatch, useSelector } from 'react-redux';
import { LayoutDashboard, CalendarDays, FilePlus2, ShieldCheck, Clock, Settings, LogOut, Users, BarChart3, Briefcase, ClipboardList, Receipt, AlertTriangle } from 'lucide-react';
import { RootState } from '@/lib/store';
import { useGetTimesheetStatusQuery } from '@/lib/api';
import authService from '@/lib/authService';
import { setWorkspace } from '@/lib/slices/authSlice';
import { hasRole, homeFor, roleLabels, workspacesOf, workspacesForPath, WORKSPACE_LABELS, Workspace } from '@/lib/roles';
import { useGetProjectProgressListQuery } from '@/lib/api';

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

  // Opening a page that belongs to another of the person's workspaces (a link, a bookmark) switches the menu to it.
  useEffect(() => {
    if (!user) return;
    const owners = workspacesForPath(pathname).filter(space => available.includes(space));
    if (owners.length && !owners.includes(current)) dispatch(setWorkspace(owners[0]));
  }, [pathname, user, available, current, dispatch]);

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
      { href: '/team/reports', label: 'Team availability', icon: Users },
      { href: '/timesheet/overview', label: 'Team timesheets', icon: Clock },
      ...(showProjects ? [{ href: '/projects', label: 'Projects', icon: Briefcase }] : [])
    ],
    hr: [
      { href: '/leave-approvals', label: 'Leave approvals', icon: CalendarDays },
      { href: '/admin/users', label: 'People', icon: Users },
      { href: '/admin/holidays', label: 'Holidays', icon: CalendarDays },
      ...(showProjects ? [{ href: '/admin/projects', label: 'Clients & projects', icon: ClipboardList }] : []),
      ...(timesheet?.enabled ? [{ href: '/timesheet/overview', label: 'Timesheets', icon: Clock }, { href: '/team/reports', label: 'Team availability', icon: Users }] : [])
    ],
    finance_manager: [
      { href: '/finance', label: 'Claims', icon: Receipt },
      { href: '/timesheet/overview', label: 'Timesheets', icon: Clock },
      { href: '/team/reports', label: 'Team availability', icon: Users },
      ...(showProjects ? [{ href: '/projects', label: 'Projects', icon: Briefcase }] : [])
    ],
    // One administrator runs everything: claims and payments, leave and WFH, people and groups, clients and projects, holidays and timesheets.
    admin: [
      { href: '/admin', label: 'Dashboard', icon: LayoutDashboard },
      { href: '/finance', label: 'Claims', icon: Receipt },
      { href: '/leave-approvals', label: 'Leave & WFH', icon: CalendarDays },
      { href: '/admin/users', label: 'People', icon: Users },
      { href: '/admin/projects', label: 'Clients & projects', icon: ClipboardList },
      { href: '/admin/holidays', label: 'Holidays', icon: CalendarDays },
      { href: '/timesheet/overview', label: 'Timesheets', icon: Clock }
    ]
  }[current];
  const isActive = (href: string) => pathname === href || (href === '/leave-dashboard' && pathname === '/submit-leave');
  return (
    <header className="workspace-header">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <div className="workspace-topbar">
        <Link href={homeFor(user)} className="desk-brand" aria-label="YDesk home"><span className="desk-emblem small">y<span /></span><span>YDesk<small>The Yellow Network</small></span></Link>
        {/* The workspace is chosen in Settings; here it is only shown. */}
        {available.length > 1 && <span className="workspace-current" aria-label="Current workspace">{WORKSPACE_LABELS[current]}</span>}
        <div className="workspace-account"><div className="account-avatar" aria-hidden="true">{user.name.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase()}</div><div className="account-name"><span>{user.name}</span><small>{roleLabels(user)}</small></div><Link href="/settings" className="icon-button" aria-label="Account settings"><Settings size={19} /></Link><button className="icon-button" aria-label="Sign out of all sessions" title="Sign out of all sessions" onClick={async () => { await authService.logout(); router.replace('/login'); }}><LogOut size={19} /></button></div>
      </div>
      <nav className="workspace-navigation" aria-label="Main navigation">{links.map(link => <Link key={link.href} href={link.href} className={isActive(link.href) ? 'active' : ''} aria-current={isActive(link.href) ? 'page' : undefined}><link.icon size={17} strokeWidth={1.8} />{link.label}</Link>)}</nav>
    </header>
  );
}
