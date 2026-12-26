import { ok } from './result.js';

const ROLE_PERMISSIONS = {
  employee: 'Can submit, view, and track own claims; view company expense policies.',
  manager: 'Can view the claims of the team they manage.',
  hr: 'Can give the final approval on leave and WFH.',
  finance_manager: 'Can approve claims, settle/mark claims as paid, view all claims, and view analytics.',
  admin: 'Full system access (all claims, users, policies, audit logs).'
};

export function registerSessionTools(server, { user }) {
  server.registerTool(
    'get_current_user',
    {
      description: 'Show who is signed in to this MCP connection and what their role allows.'
    },
    async () => ok([
      'Current Session:',
      `- Name: ${user.name}`,
      `- Email: ${user.email}`,
      `- Roles: ${(user.roles || []).join(', ')}`,
      `- Department: ${user.department || 'N/A'}`,
      `- User ID: ${user._id}`,
      `- Permissions: ${(user.roles || []).map(role => ROLE_PERMISSIONS[role] || role).join(' ')}`
    ].join('\n'))
  );
}
