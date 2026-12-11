import {
  builtInAccessRules,
  permissionCodes,
  roleCodes,
  type BuiltInAccessRule,
  type PermissionCode,
  type RoleCode,
} from '@gnomon/shared';
import type { HydratedDocument } from 'mongoose';

import { AccessRule } from './access-rule.model.js';
import { Role, type RoleDocument } from './role.model.js';

export const roleNames: Record<RoleCode, string> = {
  EMPLOYEE: 'Employee',
  REPORTING_MANAGER: 'Reporting Manager',
  LEAVE_APPROVER: 'Leave Approver',
  SHOW_MANAGER: 'Show Manager',
  HR: 'Human Resources',
  ATTENDANCE_ADMIN: 'Attendance Administrator',
  SYSTEM_ADMIN: 'System Administrator',
};

export const roleDescriptions: Record<RoleCode, string> = {
  EMPLOYEE: 'Everyone: own timecard, timesheets, leave and regularisation.',
  REPORTING_MANAGER: 'Sees and approves the attendance and leave of their team.',
  LEAVE_APPROVER: 'Approves leave sent to them (e.g. the Approver 2 pool).',
  SHOW_MANAGER: 'Runs shows and their artists.',
  HR: 'People, leave balances, approvals and overtime for everyone in scope.',
  ATTENDANCE_ADMIN: 'Attendance imports and the site settings.',
  SYSTEM_ADMIN: 'Everything, including roles and permissions.',
};

/** What each system role can do until an administrator changes it. */
export const systemRolePermissions: Record<RoleCode, PermissionCode[]> = {
  EMPLOYEE: [
    'attendance:self:read',
    'attendance:self:write',
    'regularisation:create',
    'leave:create',
    'timesheet:create',
  ],
  REPORTING_MANAGER: [
    'employee:read',
    'attendance:team:read',
    'regularisation:approve',
    'leave:approve',
  ],
  LEAVE_APPROVER: ['leave:approve'],
  SHOW_MANAGER: ['show:manage'],
  HR: [
    'employee:read',
    'employee:update',
    'employee:delete',
    'approvers:manage',
    'attendance:all:read',
    'attendance:override',
    'regularisation:approve',
    'leave:approve',
    'overtime:read',
    'overtime:manage',
    'audit:read',
  ],
  ATTENDANCE_ADMIN: [
    'attendance:all:read',
    'attendance:override',
    'regularisation:approve',
    'imports:create',
    'policy:manage',
    'approvers:manage',
    'settings:organisation',
    'settings:directory',
    'settings:communication',
    'settings:system',
    'audit:read',
  ],
  SYSTEM_ADMIN: [...permissionCodes],
};

export const builtInRuleDefinitions: Record<
  BuiltInAccessRule,
  { name: string; description: string; roleCode: RoleCode }
> = {
  everyone_employee: {
    name: 'Everyone is an Employee',
    description: 'Everyone with a login gets the Employee role for themself.',
    roleCode: 'EMPLOYEE',
  },
  approver1_manager: {
    name: 'Approver 1 manages their people',
    description:
      'Anyone who is the reporting manager (Approver 1) of someone gets the Reporting Manager role for exactly those people.',
    roleCode: 'REPORTING_MANAGER',
  },
  approver2_leave: {
    name: 'Approver 2 pool approves leave',
    description:
      'Anyone in a department’s Approver 2 pool gets the Leave Approver role for that department.',
    roleCode: 'LEAVE_APPROVER',
  },
};

/**
 * Makes sure the system roles and built-in rules exist. A system role keeps the
 * default permissions (including ones added in new versions) until an
 * administrator changes it; after that their choice is kept.
 */
export async function ensureSystemRoles(): Promise<Map<string, HydratedDocument<RoleDocument>>> {
  const roles = await Promise.all(
    roleCodes.map(async (code) => {
      const existing = await Role.findOne({ code }).exec();
      if (!existing) {
        return Role.create({
          code,
          name: roleNames[code],
          description: roleDescriptions[code],
          permissions: systemRolePermissions[code],
          isSystem: true,
          customised: false,
        }).catch(async () => Role.findOne({ code }).orFail().exec());
      }
      if (!existing.customised) {
        const defaults = systemRolePermissions[code];
        const same =
          existing.permissions.length === defaults.length &&
          defaults.every((permission) => existing.permissions.includes(permission));
        if (!same || !existing.isSystem || !existing.description) {
          existing.permissions = defaults;
          existing.isSystem = true;
          existing.description ||= roleDescriptions[code];
          await existing.save();
        }
      }
      return existing;
    }),
  );
  await ensureBuiltInRules(new Map(roles.map((role) => [role.code, role])));
  return new Map(roles.map((role) => [role.code, role]));
}

async function ensureBuiltInRules(roles: Map<string, HydratedDocument<RoleDocument>>) {
  const present = await AccessRule.countDocuments({ builtIn: { $in: [...builtInAccessRules] } });
  if (present === builtInAccessRules.length) return;
  for (const key of builtInAccessRules) {
    const definition = builtInRuleDefinitions[key];
    await AccessRule.updateOne(
      { builtIn: key },
      {
        $setOnInsert: {
          builtIn: key,
          name: definition.name,
          description: definition.description,
          enabled: true,
          roleId: roles.get(definition.roleCode)!._id,
          appliesTo: [],
          scope: key === 'everyone_employee' ? 'self' : 'attributes',
          scopeConditions: [],
          updatedBy: null,
        },
      },
      { upsert: true },
    )
      .exec()
      .catch(() => undefined);
  }
}
