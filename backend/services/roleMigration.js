import User from '../models/User.js';

// Accounts used to hold ONE role (`role: 'manager'`). They now hold a list (`roles`) that always includes `employee`:
//   employee  -> ['employee']              manager (or the older name, supervisor) -> ['employee', 'manager']
//   admin, hr, finance_manager -> ['employee', thatRole]
//   executive (retired) -> ['employee', 'hr']: they gave final leave approval and saw company insights, which HR now does
//   any other retired role -> []  (locked out until an administrator gives it a current role)
// Each account is converted on its own. Accounts that already have `roles` are never touched, so running this again
// does nothing. The old `role` field is left in place, unused, until it is cleaned up on purpose.
export const migrateRolesToArray = async () => {
  const result = await User.collection.updateMany({ roles: { $exists: false } }, [{
    $set: {
      roles: {
        $switch: {
          branches: [
            { case: { $eq: ['$role', 'employee'] }, then: ['employee'] },
            { case: { $in: ['$role', ['manager', 'supervisor']] }, then: ['employee', 'manager'] },
            { case: { $in: ['$role', ['hr', 'finance_manager', 'admin']] }, then: ['employee', '$role'] },
            { case: { $eq: ['$role', 'executive'] }, then: ['employee', 'hr'] }
          ],
          default: []
        }
      }
    }
  }]);
  return result.modifiedCount || 0;
};
