import {
  BulkEmployeeActionRequestSchema,
  type AuthUser,
  type BulkEmployeeAction,
  type BulkEmployeeActionRequest,
  type BulkEmployeeActionResult,
} from '@gnomon/shared';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { confirmCurrentPassword } from '../auth/auth.service.js';
import { User } from '../auth/user.model.js';
import { LdapSettings } from '../settings/ldap-settings.model.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { resolveCountFrom } from './attendance-counting.service.js';
import { Employee } from './employee.model.js';
import { deleteEmployee, updateEmployee } from './employee.service.js';

/** Errors that mean "keep this person, but they could be set Inactive instead". */
const deactivatableCodes = new Set(['EMPLOYEE_HAS_HISTORY', 'EMPLOYEE_IS_APPROVER']);

const actionVerbs: Record<BulkEmployeeAction, string> = {
  activate: 'activated',
  deactivate: 'deactivated',
  delete: 'deleted',
  count_attendance: 'started counting attendance for',
  stop_attendance: 'stopped counting attendance for',
  set_location: 'set the location of',
};

/**
 * Changes many people at once. Delete and deactivate need the administrator's
 * password again. Each person goes through the same checks as a single edit:
 * people with history or who approve others are kept and reported, never
 * forced. Directory (LDAP) people who are deleted or deactivated can be added
 * to the sync's ignore list so the nightly sync does not add them back.
 */
export async function bulkEmployeeAction(
  user: AuthUser,
  input: BulkEmployeeActionRequest,
  ip: string | null,
): Promise<BulkEmployeeActionResult> {
  const { action, employeeIds, excludeFromDirectorySync, password, countFrom, locationId } =
    BulkEmployeeActionRequestSchema.parse(input);
  if (action === 'delete' || action === 'deactivate') {
    await confirmCurrentPassword(user, password, ip);
  }
  const from = action === 'count_attendance' ? resolveCountFrom(countFrom) : undefined;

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
      else if (action === 'deactivate') await updateEmployee(user, ref.id, { status: 'inactive' });
      else if (action === 'activate') await updateEmployee(user, ref.id, { status: 'active' });
      else if (action === 'count_attendance') {
        await updateEmployee(user, ref.id, { countsAttendance: true, countsAttendanceFrom: from });
      } else if (action === 'stop_attendance') {
        await updateEmployee(user, ref.id, { countsAttendance: false });
      } else {
        await updateEmployee(user, ref.id, { locationId: locationId ?? null });
      }
      result.done.push(ref);
      if (action !== 'delete' && action !== 'deactivate') continue;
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
    action: `employee.bulk_${action}`,
    severity: action === 'delete' || action === 'deactivate' ? 'warn' : 'info',
    outcome: 'success',
    message: `${user.displayName} ${actionVerbs[action]} ${result.done.length} people (${result.failed.length} unchanged)`,
    metadata: {
      done: result.done.map((person) => person.employeeCode),
      failed: result.failed.map((person) => person.employeeCode),
      syncExclusionsAdded: result.syncExclusionsAdded,
    },
  });
  return result;
}
