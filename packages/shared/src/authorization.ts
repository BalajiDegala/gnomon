import { z } from 'zod';

export const permissionCodes = [
  'employee:read',
  'employee:update',
  'attendance:self:read',
  'attendance:self:write',
  'attendance:team:read',
  'attendance:all:read',
  'attendance:override',
  'regularisation:create',
  'regularisation:approve',
  'leave:create',
  'leave:approve',
  'timesheet:create',
  'show:manage',
  'imports:create',
  'policy:manage',
  'audit:read',
  'system:events:read',
  'employee:delete',
  'roles:manage',
  'approvers:manage',
  'settings:organisation',
  'settings:directory',
  'settings:communication',
  'settings:system',
  'overtime:read',
  'overtime:manage',
] as const;

export const PermissionCodeSchema = z.enum(permissionCodes);
export type PermissionCode = z.infer<typeof PermissionCodeSchema>;

export const roleCodes = [
  'EMPLOYEE',
  'REPORTING_MANAGER',
  'LEAVE_APPROVER',
  'SHOW_MANAGER',
  'HR',
  'ATTENDANCE_ADMIN',
  'SYSTEM_ADMIN',
] as const;

/** The built-in (system) roles. Custom roles have codes of their own. */
export const RoleCodeSchema = z.enum(roleCodes);
export type RoleCode = z.infer<typeof RoleCodeSchema>;

/** Any role's code: a system role or a custom one (e.g. SUPERVISOR_LIGHTING). */
export const AnyRoleCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Use capital letters, digits and _ (e.g. TEAM_SUPERVISOR)');

export const scopeTypes = [
  'self',
  'direct_reports',
  'show',
  'department',
  'location',
  'company',
  /** People matching attribute conditions (department, designation, location...). */
  'attributes',
] as const;

export const ScopeTypeSchema = z.enum(scopeTypes);
export type ScopeType = z.infer<typeof ScopeTypeSchema>;

/**
 * Person details access can be limited by. Values are names for department and
 * designation, ids for location, reporting manager and employee.
 */
export const accessAttributes = [
  'department',
  'designation',
  'location',
  'employmentType',
  'probationStatus',
  'profileSource',
  'reportingManager',
  'employee',
] as const;
export const AccessAttributeSchema = z.enum(accessAttributes);
export type AccessAttribute = z.infer<typeof AccessAttributeSchema>;

export const accessAttributeLabels: Record<AccessAttribute, string> = {
  department: 'Department',
  designation: 'Designation',
  location: 'Location',
  employmentType: 'Employment type',
  probationStatus: 'Probation',
  profileSource: 'Added from',
  reportingManager: 'Reports to',
  employee: 'Specific people',
};

/** "Department is one of Compositing, Roto": every condition must hold. */
export const AccessConditionSchema = z.object({
  attribute: AccessAttributeSchema,
  values: z.array(z.string().trim().min(1).max(200)).min(1).max(500),
});
export type AccessCondition = z.infer<typeof AccessConditionSchema>;

export interface AuthorizationScope {
  type: ScopeType;
  ids: string[];
  conditions?: AccessCondition[];
}

export interface PermissionInfo {
  code: PermissionCode;
  area: string;
  label: string;
  description: string;
}

/** Every permission, grouped by area, as shown on the Roles & permissions page. */
export const permissionCatalog: PermissionInfo[] = [
  {
    code: 'attendance:self:read',
    area: 'My work',
    label: 'See own attendance',
    description: 'Own timecard, calendar and Catch-up.',
  },
  {
    code: 'attendance:self:write',
    area: 'My work',
    label: 'Use the timecard',
    description: 'Start and stop the timecard; answer Catch-up.',
  },
  {
    code: 'timesheet:create',
    area: 'My work',
    label: 'Fill timesheets',
    description: 'Record show time.',
  },
  {
    code: 'leave:create',
    area: 'My work',
    label: 'Apply for leave',
    description: 'Apply for and cancel own leave.',
  },
  {
    code: 'regularisation:create',
    area: 'My work',
    label: 'Request regularisation',
    description: 'Ask to correct own attendance.',
  },
  {
    code: 'attendance:team:read',
    area: 'Team',
    label: 'See team attendance',
    description: 'Team calendar and attendance of the people in scope.',
  },
  {
    code: 'attendance:all:read',
    area: 'Team',
    label: 'See everyone’s attendance',
    description: 'Attendance details of everyone in scope, across teams.',
  },
  {
    code: 'attendance:override',
    area: 'Team',
    label: 'Correct attendance',
    description:
      'Mark a day present, half day or LOP with a reason, and remind people about days to explain.',
  },
  {
    code: 'leave:approve',
    area: 'Approvals',
    label: 'Approve leave',
    description: 'Approve or reject leave sent to them.',
  },
  {
    code: 'regularisation:approve',
    area: 'Approvals',
    label: 'Approve regularisation',
    description: 'Approve or reject attendance corrections.',
  },
  {
    code: 'overtime:read',
    area: 'Approvals',
    label: 'See overtime',
    description: 'Overtime, comp off and carry-forward of people in scope.',
  },
  {
    code: 'overtime:manage',
    area: 'Approvals',
    label: 'Grant comp off',
    description: 'Grant, change or reject comp off on the Overtime page.',
  },
  {
    code: 'employee:read',
    area: 'People',
    label: 'See people',
    description: 'The People page for people in scope.',
  },
  {
    code: 'employee:update',
    area: 'People',
    label: 'Edit people',
    description: 'Add and edit people, set them Inactive, adjust leave balances.',
  },
  {
    code: 'employee:delete',
    area: 'People',
    label: 'Delete people',
    description: 'Delete people without history (bulk delete).',
  },
  {
    code: 'approvers:manage',
    area: 'People',
    label: 'Manage approvers',
    description: 'Departments & approvers, approver overrides and the users CSV import.',
  },
  {
    code: 'show:manage',
    area: 'Shows',
    label: 'Manage shows',
    description: 'Create shows and assign artists.',
  },
  {
    code: 'imports:create',
    area: 'Data',
    label: 'Import attendance',
    description: 'Upload biometric, access-card and timecard data.',
  },
  {
    code: 'audit:read',
    area: 'Data',
    label: 'Read audit trail',
    description: 'Attendance details and change history.',
  },
  {
    code: 'system:events:read',
    area: 'Data',
    label: 'Read system events',
    description: 'The System events log.',
  },
  {
    code: 'policy:manage',
    area: 'Settings',
    label: 'Leave policy & holidays',
    description: 'Leave policy, credits, holidays and locations.',
  },
  {
    code: 'settings:organisation',
    area: 'Settings',
    label: 'Organisation settings',
    description: 'Shifts.',
  },
  {
    code: 'settings:directory',
    area: 'Settings',
    label: 'Directory (AD)',
    description: 'Active Directory sign-in and the nightly sync.',
  },
  {
    code: 'settings:communication',
    area: 'Settings',
    label: 'Email & tips',
    description: 'Mail server settings and tips.',
  },
  {
    code: 'settings:system',
    area: 'Settings',
    label: 'Settings export / import',
    description: 'Download or load all settings as JSON.',
  },
  {
    code: 'roles:manage',
    area: 'Settings',
    label: 'Roles & permissions',
    description: 'Accounts, roles, automatic rules and who can do what.',
  },
];
