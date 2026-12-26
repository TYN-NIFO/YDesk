// The roles YDesk knows. A person has ONE account and a list of roles (`roles`), always including `employee`:
// everybody logs their own time, leave and expenses, and elevated roles add their extra duties on top.
// The Executive role was removed. An account that holds no current role cannot sign in until an administrator
// gives it one (the data is not changed automatically).
export const ROLES = ['employee', 'manager', 'hr', 'finance_manager', 'admin'];
// Highest first. Only used to show one label for a person (the `role` shown in the app and in older API clients).
export const ROLE_PRIORITY = ['admin', 'hr', 'finance_manager', 'manager', 'employee'];

export const rolesOf = (user) => (Array.isArray(user?.roles) ? user.roles : []).filter(role => ROLES.includes(role));
export const hasCurrentRole = (user) => rolesOf(user).length > 0;
// True when the person holds at least one of these roles.
export const hasRole = (user, ...wanted) => {
  const allowed = wanted.flat();
  return rolesOf(user).some(role => allowed.includes(role));
};
export const primaryRole = (user) => ROLE_PRIORITY.find(role => rolesOf(user).includes(role)) || null;
// A list from the outside (an array, or one legacy string) cleaned up: valid, unique, `employee` always included.
export const normalizeRoles = (input) => {
  const list = [...new Set((Array.isArray(input) ? input : [input]).filter(role => ROLES.includes(role)))];
  return list.length && !list.includes('employee') ? ['employee', ...list] : list;
};
export const RETIRED_ROLE_MESSAGE = 'Your role has been removed from YDesk. Please ask an administrator to give you a current role.';
