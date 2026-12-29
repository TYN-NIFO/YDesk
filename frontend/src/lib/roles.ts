// One account, several roles. A person holds a list of roles (`user.roles`), and `employee` is always one of them: everybody
// logs their own time, leave and expenses. Extra roles add duties on top. `user.role` is only a label for the
// highest role (the server sends it for display); every permission check uses `roles`.
export const ROLE_CONFIG = {
  employee: { label: 'Employee', home: '/employee', managePeople: false, manageLeave: false },
  manager: { label: 'Manager', home: '/employee', managePeople: false, manageLeave: true },
  hr: { label: 'HR', home: '/employee', managePeople: false, manageLeave: true },
  finance_manager: { label: 'Finance manager', home: '/finance', managePeople: false, manageLeave: false },
  admin: { label: 'Administrator', home: '/admin', managePeople: true, manageLeave: true },
} as const;

export type AppRole = keyof typeof ROLE_CONFIG;
export const ALL_ROLES = Object.keys(ROLE_CONFIG) as AppRole[];
export const roleConfig = (role: string) => ROLE_CONFIG[role as AppRole] || ROLE_CONFIG.employee;

type WithRoles = { roles?: string[] | null; role?: string | null } | null | undefined;

// The person's roles. An older server response with only `role` still works.
export const rolesOf = (user: WithRoles): string[] => {
  if (user?.roles?.length) return user.roles;
  return user?.role ? (user.role === 'employee' ? ['employee'] : ['employee', user.role]) : [];
};
// A role as a readable word (HR, FINANCE MANAGER). Never throws, so an account with no role cannot break a screen.
export const roleWord = (role?: string | null) => (role ? role.replaceAll('_', ' ').toUpperCase() : 'NO ROLE');
// True when the person holds at least one of these roles.
export const hasRole = (user: WithRoles, ...wanted: string[]) => {
  const allowed = wanted.flat();
  return rolesOf(user).some(role => allowed.includes(role));
};
// Several role names as one readable line, for example "Employee · Manager".
export const roleLabels = (user: WithRoles) => ALL_ROLES.filter(role => rolesOf(user).includes(role)).map(role => ROLE_CONFIG[role].label).join(' · ');

// Where a person lands after signing in: their highest role's dashboard, otherwise My workspace.
export const homeFor = (user: WithRoles) => (hasRole(user, 'admin') ? '/admin' : hasRole(user, 'finance_manager') ? '/finance' : '/employee');

// Workspaces: "My workspace" (everyone: own expenses, leave, feedback and timesheet) plus one per extra role.
export type Workspace = 'me' | 'manager' | 'hr' | 'finance_manager' | 'admin';
// Where each workspace opens.
export const LANDING: Record<Workspace, string> = { me: '/employee', manager: '/manager', hr: '/leave-approvals', finance_manager: '/finance', admin: '/admin' };
export const WORKSPACE_LABELS: Record<Workspace, string> = { me: 'My workspace', manager: 'Manager', hr: 'HR', finance_manager: 'Finance', admin: 'Admin' };
export const workspacesOf = (user: WithRoles): Workspace[] => ['me', ...(['manager', 'hr', 'finance_manager', 'admin'] as const).filter(role => rolesOf(user).includes(role))];
// The workspaces whose menu a page belongs to. A page that several share (leave approvals, projects) or that belongs to none
// (a claim's detail page) stays in whichever workspace the person is already in, so the list is empty or has several names.
export const workspacesForPath = (pathname: string): Workspace[] => {
  // HR runs people and projects; the rest of /admin (error codes, timesheet settings) is Admin only.
  if (['/admin/users', '/admin/projects', '/admin/holidays'].some(path => pathname.startsWith(path))) return ['hr', 'admin'];
  if (pathname.startsWith('/admin')) return ['admin'];
  // Admin runs the finance review too (approve, reject, pay).
  if (pathname === '/finance') return ['finance_manager', 'admin'];
  if (pathname === '/manager') return ['manager'];
  if (pathname.startsWith('/leave-approvals') || pathname.startsWith('/approvals')) return ['manager', 'hr', 'admin'];
  if (pathname.startsWith('/team/') || pathname.startsWith('/projects') || pathname.startsWith('/timesheet/overview')) return ['manager', 'hr', 'finance_manager', 'admin'];
  if (['/employee', '/submit-claim', '/submit-leave', '/leave-dashboard', '/feedback', '/timesheet'].includes(pathname)) return ['me'];
  return [];
};
