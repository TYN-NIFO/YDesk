'use client';

import { ROLE_CONFIG, ALL_ROLES } from '@/lib/roles';

// One account holds several roles. Employee is always on: every person logs their own time, leave and expenses.
// HR cannot give the Admin role (hideAdmin), and nobody changes their own roles (locked).
export default function RolePicker({ value, onChange, hideAdmin = false, locked = false }: { value: string[]; onChange: (roles: string[]) => void; hideAdmin?: boolean; locked?: boolean }) {
  const toggle = (role: string) => {
    const next = value.includes(role) ? value.filter(entry => entry !== role) : [...value, role];
    onChange(['employee', ...next.filter(entry => entry !== 'employee')]);
  };
  return (
    <fieldset>
      <legend className="block text-sm font-medium text-gray-700">Roles *</legend>
      <div className="mt-2 grid grid-cols-2 gap-2">
        {ALL_ROLES.filter(role => !(hideAdmin && role === 'admin')).map(role => (
          <label key={role} className="flex items-center gap-2 text-sm text-gray-800">
            <input type="checkbox" checked={value.includes(role)} disabled={role === 'employee' || locked} onChange={() => toggle(role)} />
            {ROLE_CONFIG[role].label}
          </label>
        ))}
      </div>
      <p className="mt-1 text-xs text-gray-500">{locked ? 'You cannot change your own roles. Ask another HR person or an administrator.' : 'Everyone is an employee. Add the roles this person also holds.'}</p>
    </fieldset>
  );
}
