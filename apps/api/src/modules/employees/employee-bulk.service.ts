import {
  BulkEmployeeActionRequestSchema,
  type AuthUser,
  type BulkEmployeeActionRequest,
  type BulkEmployeeActionResult,
} from '@gnomon/shared';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { confirmCurrentPassword } from '../auth/auth.service.js';
import { User } from '../auth/user.model.js';
import { LdapSettings } from '../settings/ldap-settings.model.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { Employee } from './employee.model.js';
import { deleteEmployee, updateEmployee } from './employee.service.js';

/** Errors that mean "keep this person, but they could be set Inactive instead". */
const deactivatableCodes = new Set(['EMPLOYEE_HAS_HISTORY', 'EMPLOYEE_IS_APPROVER']);

/**
 * Deletes or deactivates many people after the administrator re-enters their
 * password. Each person goes through the same checks as a single delete or
 * edit: people with history or who approve others are kept and reported, never
 * forced. Directory (LDAP) people can be added to the sync's ignore list so
 * the nightly sync does not add them back.
 */
export async function bulkEmployeeAction(
  user: AuthUser,
  input: BulkEmployeeActionRequest,
  ip: string | null,
): Promise<BulkEmployeeActionResult> {
  const { action, employeeIds, excludeFromDirectorySync, password } =
    BulkEmployeeActionRequestSchema.parse(input);
  await confirmCurrentPassword(user, password, ip);

  const ids = [...new Set(employeeIds)].filter((id) => id !== user.employeeId);
  const employees = await Employee.find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } })
    .select({
      employeeCode: 1,
      firstName: 1,
      lastName: 1,
      email: 1,
      hrProfile: 1,
      profileSource: 1,
    })
    .lean()
    .exec();
  const ldapUsers = await User.find({
    employeeId: { $in: employees.map((employee) => employee._id) },
    authSource: 'ldap',
  })
    .select({ employeeId: 1 })
    .lean()
    .exec();
  const ldapEmployeeIds = new Set(ldapUsers.map((account) => String(account.employeeId)));

  const result: BulkEmployeeActionResult = {
    action,
    done: [],
    failed: [],
    syncExclusionsAdded: 0,
  };
  if (employeeIds.includes(user.employeeId)) {
    result.failed.push({
      id: user.employeeId,
      employeeCode: user.employeeCode,
      name: user.displayName,
      reason: 'Your own account is never changed here',
      canDeactivate: false,
    });
  }
  const directoryLogins: string[] = [];
  for (const employee of employees) {
    const ref = {
      id: String(employee._id),
      employeeCode: employee.employeeCode,
      name: employee.hrProfile?.fullName || `${employee.firstName} ${employee.lastName}`.trim(),
    };
    try {
      if (action === 'delete') await deleteEmployee(user, ref.id);
      else await updateEmployee(user, ref.id, { status: 'inactive' });
      result.done.push(ref);
      const fromDirectory =
        employee.profileSource === 'ldap' || ldapEmployeeIds.has(String(employee._id));
      const login = employee.hrProfile?.userId || employee.email.split('@')[0];
      if (fromDirectory && login) directoryLogins.push(login);
    } catch (error) {
      result.failed.push({
        ...ref,
        reason: error instanceof Error ? error.message : 'Could not be changed',
        canDeactivate:
          action === 'delete' && error instanceof HttpError && deactivatableCodes.has(error.code),
      });
    }
  }

  if (excludeFromDirectorySync && directoryLogins.length > 0) {
    const before = await LdapSettings.findOne({ key: 'ldap' }).select({ sync: 1 }).lean().exec();
    if (before) {
      const existing = new Set(
        (before.sync?.excluded ?? []).map((rule: string) => rule.toLowerCase()),
      );
      const added = [...new Set(directoryLogins)].filter(
        (login) => !existing.has(login.toLowerCase()),
      );
      if (added.length > 0) {
        await LdapSettings.updateOne(
          { key: 'ldap' },
          { $addToSet: { 'sync.excluded': { $each: added } } },
        ).exec();
      }
      result.syncExclusionsAdded = added.length;
    }
  }

  recordEvent({
    category: 'employee',
    action: action === 'delete' ? 'employee.bulk_delete' : 'employee.bulk_deactivate',
    severity: 'warn',
    outcome: 'success',
    message: `${user.displayName} ${action === 'delete' ? 'deleted' : 'deactivated'} ${result.done.length} people (${result.failed.length} unchanged)`,
    metadata: {
      done: result.done.map((person) => person.employeeCode),
      failed: result.failed.map((person) => person.employeeCode),
      syncExclusionsAdded: result.syncExclusionsAdded,
    },
  });
  return result;
}
