import type { SystemEventCategory } from '@gnomon/shared';

/**
 * Names for API routes in the system event log. Routes not listed still get an
 * event (when recorded) named after their method and path.
 */
interface CatalogEntry {
  method: string;
  /** Path under /api/v1 with :params. */
  pattern: string;
  category: SystemEventCategory;
  action: string;
  message: string;
  /** Subject type for the route's first :param. */
  subject?: string;
  /** Do not record successful calls (high-volume, low-value). */
  quietOnSuccess?: boolean;
  /** Top-level request body fields copied into the event metadata (never secrets). */
  capture?: string[];
}

const entries: CatalogEntry[] = [
  // Authentication
  {
    method: 'POST',
    pattern: '/auth/login',
    category: 'auth',
    action: 'auth.login',
    message: 'Signed in',
    capture: ['userId'],
  },
  {
    method: 'POST',
    pattern: '/auth/logout',
    category: 'auth',
    action: 'auth.logout',
    message: 'Signed out',
  },
  {
    method: 'POST',
    pattern: '/auth/refresh',
    category: 'auth',
    action: 'auth.refresh',
    message: 'Refreshed session',
    quietOnSuccess: true,
  },
  // Timecard and timesheets
  {
    method: 'POST',
    pattern: '/timecard/sessions/:sessionId/confirm-stop',
    category: 'timecard',
    action: 'timecard.auto_stop_confirmed',
    message: 'Confirmed automatic 07:00 stop',
  },
  {
    method: 'POST',
    pattern: '/timecard/start',
    category: 'timecard',
    action: 'timecard.start',
    message: 'Started workday',
    capture: ['workMode', 'shiftId'],
  },
  {
    method: 'POST',
    pattern: '/timecard/stop',
    category: 'timecard',
    action: 'timecard.stop',
    message: 'Stopped workday',
  },
  {
    method: 'POST',
    pattern: '/timesheets/entries',
    category: 'timesheet',
    action: 'timesheet.entry_created',
    message: 'Added timesheet entry',
  },
  {
    method: 'PATCH',
    pattern: '/timesheets/entries/:entryId',
    category: 'timesheet',
    action: 'timesheet.entry_updated',
    message: 'Updated timesheet entry',
    subject: 'timesheet_entry',
  },
  {
    method: 'DELETE',
    pattern: '/timesheets/entries/:entryId',
    category: 'timesheet',
    action: 'timesheet.entry_deleted',
    message: 'Deleted timesheet entry',
    subject: 'timesheet_entry',
  },
  // Leave
  {
    method: 'POST',
    pattern: '/leaves',
    category: 'leave',
    action: 'leave.requested',
    message: 'Applied for leave',
    capture: ['leaveType', 'startDate', 'endDate', 'dayPart'],
  },
  {
    method: 'POST',
    pattern: '/leaves/:requestId/cancel',
    category: 'leave',
    action: 'leave.cancelled',
    message: 'Cancelled leave request',
    subject: 'leave_request',
  },
  {
    method: 'POST',
    pattern: '/approvals/leaves/:requestId/decision',
    category: 'leave',
    action: 'leave.decided',
    message: 'Decided leave request',
    subject: 'leave_request',
    capture: ['decision'],
  },
  // Regularisation
  {
    method: 'POST',
    pattern: '/regularisations',
    category: 'regularisation',
    action: 'regularisation.requested',
    message: 'Requested regularisation',
    capture: ['workDate', 'source', 'missingEvent'],
  },
  {
    method: 'POST',
    pattern: '/regularisations/:requestId/cancel',
    category: 'regularisation',
    action: 'regularisation.cancelled',
    message: 'Cancelled regularisation request',
    subject: 'regularisation_request',
  },
  {
    method: 'POST',
    pattern: '/approvals/regularisations/:requestId/decision',
    category: 'regularisation',
    action: 'regularisation.decided',
    message: 'Decided regularisation request',
    subject: 'regularisation_request',
    capture: ['decision'],
  },
  // Imports
  {
    method: 'POST',
    pattern: '/imports/users/csv/preview',
    category: 'import',
    action: 'import.users_preview',
    message: 'Validated a user directory file',
    quietOnSuccess: true,
  },
  {
    method: 'POST',
    pattern: '/imports/users/csv',
    category: 'import',
    action: 'import.users',
    message: 'Imported user directory',
  },
  {
    method: 'POST',
    pattern: '/imports/timecards/json',
    category: 'import',
    action: 'import.timecards',
    message: 'Imported timecard data',
  },
  {
    method: 'POST',
    pattern: '/imports/approval-routes/csv',
    category: 'import',
    action: 'import.approval_routes',
    message: 'Imported approval routes',
  },
  {
    method: 'POST',
    pattern: '/imports/leave-balances/workbook',
    category: 'import',
    action: 'import.leave_balances',
    message: 'Imported leave balances',
  },
  {
    method: 'POST',
    pattern: '/imports/attendance/access-card/door-workbook',
    category: 'import',
    action: 'import.attendance_door_workbook',
    message: 'Imported door attendance workbook',
  },
  {
    method: 'POST',
    pattern: '/imports/attendance/:source/csv',
    category: 'import',
    action: 'import.attendance_csv',
    message: 'Imported attendance CSV',
    subject: 'attendance_source',
  },
  {
    method: 'DELETE',
    pattern: '/imports/:batchId',
    category: 'import',
    action: 'import.deleted',
    message: 'Deleted attendance import',
    subject: 'import_batch',
  },
  {
    method: 'PUT',
    pattern: '/availability/me',
    category: 'employee',
    action: 'availability.mode_changed',
    message: 'Changed availability mode',
    capture: ['mode'],
  },
  {
    method: 'POST',
    pattern: '/announcements',
    category: 'notification',
    action: 'announcement.sent',
    message: 'Sent a message to employees',
    capture: ['title', 'audience', 'durationDays'],
  },
  {
    method: 'POST',
    pattern: '/announcements/:announcementId/read',
    category: 'notification',
    action: 'announcement.read',
    message: 'Read a message',
    subject: 'announcement',
    quietOnSuccess: true,
  },
  {
    method: 'DELETE',
    pattern: '/announcements/:announcementId',
    category: 'notification',
    action: 'announcement.withdrawn',
    message: 'Withdrew a message',
    subject: 'announcement',
  },
  {
    method: 'PUT',
    pattern: '/administration/leave-policy',
    category: 'administration',
    action: 'leave_policy.updated',
    message: 'Updated the leave policy',
  },
  {
    method: 'POST',
    pattern: '/administration/leave-policy/monthly-credit',
    category: 'leave',
    action: 'leave.monthly_credit_run',
    message: 'Ran or previewed the monthly leave credit',
    capture: ['month', 'dryRun', 'employeeIds'],
  },
  {
    method: 'POST',
    pattern: '/administration/leave-policy/credits',
    category: 'leave',
    action: 'leave.group_credit',
    message: 'Credited leave to a group',
    capture: ['leaveType', 'days', 'audience', 'reason', 'dryRun'],
  },
  // Overtime & comp off
  {
    method: 'POST',
    pattern: '/overtime/mine/request',
    category: 'leave',
    action: 'overtime.comp_off_requested',
    message: 'Requested comp off for a long day',
    capture: ['workDate'],
  },
  {
    method: 'POST',
    pattern: '/overtime/mine/carry-forward',
    category: 'regularisation',
    action: 'overtime.carry_forward_sent',
    message: 'Sent carry-forward hours for approval',
    capture: ['workDate'],
  },
  {
    method: 'POST',
    pattern: '/overtime/approvals/:id/decision',
    category: 'leave',
    action: 'overtime.comp_off_decided',
    message: 'Decided comp off request',
    subject: 'overtime_day',
    capture: ['decision'],
  },
  {
    method: 'PUT',
    pattern: '/overtime/settings',
    category: 'administration',
    action: 'overtime.settings_saved',
    message: 'Saved overtime & comp off settings',
  },
  {
    method: 'PUT',
    pattern: '/attendance-sources',
    category: 'administration',
    action: 'attendance_sources.saved',
    message: 'Saved the attendance sources (biometric / access card)',
    capture: ['biometric', 'accessCard'],
  },
  {
    method: 'POST',
    pattern: '/overtime/admin-action',
    category: 'leave',
    action: 'overtime.admin_action',
    message: 'Granted, adjusted or rejected comp off on the Overtime page',
    capture: ['action', 'days', 'reason'],
  },
  {
    method: 'POST',
    pattern: '/administration/leave-policy/comp-off',
    category: 'leave',
    action: 'leave.comp_off_granted',
    message: 'Granted comp off',
    capture: ['employeeId', 'workedDate', 'days', 'reason'],
  },
  {
    method: 'POST',
    pattern: '/administration/leave-policy/sheet',
    category: 'leave',
    action: 'leave.sheet_applied',
    message: 'Edited leave details in the grid or imported a CSV',
    capture: ['year', 'reason', 'dryRun'],
  },
  {
    method: 'PUT',
    pattern: '/administration/leave-policy/employees',
    category: 'employee',
    action: 'employee.employment_updated',
    message: 'Changed employment type, probation or joining date',
    capture: ['employmentType', 'probationStatus', 'probationEndDate', 'joiningDate'],
  },
  {
    method: 'PUT',
    pattern: '/administration/ldap/sync',
    category: 'administration',
    action: 'ldap.sync_settings_updated',
    message: 'Changed the directory sync settings',
    capture: ['enabled', 'filter'],
  },
  {
    method: 'POST',
    pattern: '/administration/ldap/sync/run',
    category: 'administration',
    action: 'ldap.sync_run',
    message: 'Ran or previewed the directory sync',
    capture: ['dryRun'],
  },
  // Employees and access
  {
    method: 'POST',
    pattern: '/employees',
    category: 'employee',
    action: 'employee.created',
    message: 'Created employee',
  },
  {
    method: 'POST',
    pattern: '/employees/bulk',
    category: 'employee',
    action: 'employee.bulk_action',
    message: 'Deleted or deactivated employees in bulk',
    capture: ['action', 'excludeFromDirectorySync'],
  },
  {
    method: 'PATCH',
    pattern: '/employees/:employeeId',
    category: 'employee',
    action: 'employee.updated',
    message: 'Updated employee',
    subject: 'employee',
  },
  {
    method: 'DELETE',
    pattern: '/employees/:employeeId',
    category: 'employee',
    action: 'employee.deleted',
    message: 'Deleted employee',
    subject: 'employee',
  },
  {
    method: 'POST',
    pattern: '/administration/security/accounts',
    category: 'security',
    action: 'security.account_provisioned',
    message: 'Provisioned user account',
  },
  {
    method: 'PATCH',
    pattern: '/administration/security/accounts/:userId',
    category: 'security',
    action: 'security.account_updated',
    message: 'Updated user account',
    subject: 'user',
  },
  {
    method: 'PUT',
    pattern: '/administration/security/accounts/:userId/roles',
    category: 'security',
    action: 'security.role_assigned',
    message: 'Assigned role',
    subject: 'user',
    capture: ['roleCode', 'scopeType'],
  },
  {
    method: 'POST',
    pattern: '/administration/security/accounts/:userId/roles/:assignmentId/revoke',
    category: 'security',
    action: 'security.role_revoked',
    message: 'Revoked role',
    subject: 'user',
  },
  // Administration
  {
    method: 'POST',
    pattern: '/administration/approval-policies',
    category: 'administration',
    action: 'admin.department_created',
    message: 'Added a department',
    capture: ['departmentName'],
  },
  {
    method: 'POST',
    pattern: '/administration/approval-policies/:policyId/rename',
    category: 'administration',
    action: 'admin.department_renamed',
    message: 'Renamed a department',
    subject: 'approval_policy',
    capture: ['departmentName'],
  },
  {
    method: 'POST',
    pattern: '/administration/approval-policies/:policyId/merge',
    category: 'administration',
    action: 'admin.department_merged',
    message: 'Merged a department into another',
    subject: 'approval_policy',
  },
  {
    method: 'DELETE',
    pattern: '/administration/approval-policies/:policyId',
    category: 'administration',
    action: 'admin.department_deleted',
    message: 'Removed a department',
    subject: 'approval_policy',
  },
  {
    method: 'PUT',
    pattern: '/reports/attendance-day/override',
    category: 'timecard',
    action: 'attendance.override',
    message: 'Corrected a day of attendance',
    capture: ['workDate', 'status'],
  },
  {
    method: 'POST',
    pattern: '/reports/attendance-reminders',
    category: 'timecard',
    action: 'attendance.reminders',
    message: 'Sent attendance reminders',
  },
  {
    method: 'GET',
    pattern: '/reports/attendance-day',
    category: 'timecard',
    action: 'attendance.day_viewed',
    message: 'Viewed a day of attendance',
    quietOnSuccess: true,
  },
  {
    method: 'GET',
    pattern: '/employees/departments',
    category: 'employee',
    action: 'employee.departments_listed',
    message: 'Listed departments',
    quietOnSuccess: true,
  },
  {
    method: 'PUT',
    pattern: '/administration/approval-policies/:policyId',
    category: 'administration',
    action: 'admin.approval_policy_updated',
    message: 'Updated department approval route',
    subject: 'approval_policy',
  },
  {
    method: 'PUT',
    pattern: '/administration/holidays',
    category: 'administration',
    action: 'admin.holiday_saved',
    message: 'Saved holiday',
  },
  {
    method: 'POST',
    pattern: '/administration/holidays/:holidayId/archive',
    category: 'administration',
    action: 'admin.holiday_archived',
    message: 'Archived holiday',
    subject: 'holiday',
  },
  {
    method: 'POST',
    pattern: '/administration/locations',
    category: 'administration',
    action: 'admin.location_created',
    message: 'Created location',
  },
  {
    method: 'PUT',
    pattern: '/administration/employee-locations/:employeeCode',
    category: 'administration',
    action: 'admin.employee_location_updated',
    message: 'Changed employee location',
    subject: 'employee',
  },
  {
    method: 'PUT',
    pattern: '/administration/leave-balances/:employeeCode',
    category: 'administration',
    action: 'admin.leave_balance_updated',
    message: 'Changed leave balance',
    subject: 'employee',
    capture: ['leaveType', 'year', 'entitledDays', 'adjustedDays'],
  },
  {
    method: 'POST',
    pattern: '/administration/shifts',
    category: 'administration',
    action: 'admin.shift_created',
    message: 'Created shift',
  },
  {
    method: 'PUT',
    pattern: '/administration/shifts/:shiftId',
    category: 'administration',
    action: 'admin.shift_updated',
    message: 'Updated shift',
    subject: 'shift',
  },
  {
    method: 'PUT',
    pattern: '/administration/smtp',
    category: 'administration',
    action: 'admin.smtp_updated',
    message: 'Updated email (SMTP) settings',
  },
  {
    method: 'POST',
    pattern: '/administration/site-preferences/import',
    category: 'administration',
    action: 'admin.site_preferences_imported',
    message: 'Previewed or imported site preferences from a JSON file',
    capture: ['sections', 'dryRun'],
  },
  {
    method: 'POST',
    pattern: '/administration/smtp/test',
    category: 'administration',
    action: 'admin.smtp_tested',
    message: 'Sent SMTP test email',
  },
  {
    method: 'PUT',
    pattern: '/administration/ldap',
    category: 'administration',
    action: 'admin.ldap_updated',
    message: 'Updated directory (LDAP) settings',
  },
  {
    method: 'POST',
    pattern: '/administration/ldap/test',
    category: 'administration',
    action: 'admin.ldap_tested',
    message: 'Tested directory (LDAP) connection',
  },
  {
    method: 'PUT',
    pattern: '/administration/tips',
    category: 'administration',
    action: 'admin.tips_updated',
    message: 'Updated tips settings',
  },
  {
    method: 'POST',
    pattern: '/shows',
    category: 'administration',
    action: 'show.created',
    message: 'Created show',
  },
  {
    method: 'PATCH',
    pattern: '/shows/:showId',
    category: 'administration',
    action: 'show.updated',
    message: 'Updated show',
    subject: 'show',
  },
  // Notifications: marking as read is routine.
  {
    method: 'POST',
    pattern: '/notifications/read-all',
    category: 'notification',
    action: 'notification.read_all',
    message: 'Marked notifications read',
    quietOnSuccess: true,
  },
  {
    method: 'POST',
    pattern: '/notifications/:notificationId/read',
    category: 'notification',
    action: 'notification.read',
    message: 'Marked notification read',
    subject: 'notification',
    quietOnSuccess: true,
  },
];

interface CompiledEntry extends CatalogEntry {
  regex: RegExp;
}

const API_PREFIX = '/api/v1';

const compiled: CompiledEntry[] = entries.map((entry) => ({
  ...entry,
  regex: new RegExp(`^${API_PREFIX}${entry.pattern.replace(/:[A-Za-z]+/g, '([^/]+)')}/?$`),
}));

/** Category for routes missing from the catalog, from the first path segment. */
const categoryByPrefix: Array<[string, SystemEventCategory]> = [
  ['/auth', 'auth'],
  ['/timecard', 'timecard'],
  ['/timesheets', 'timesheet'],
  ['/leaves', 'leave'],
  ['/approvals/leaves', 'leave'],
  ['/regularisations', 'regularisation'],
  ['/approvals/regularisations', 'regularisation'],
  ['/overtime', 'leave'],
  ['/imports', 'import'],
  ['/employees', 'employee'],
  ['/administration/security', 'security'],
  ['/administration', 'administration'],
  ['/notifications', 'notification'],
  ['/reconciliation', 'timecard'],
];

export interface RouteMatch {
  route: string | null;
  category: SystemEventCategory;
  action: string;
  message: string;
  subject: { type: string; id: string } | null;
  quietOnSuccess: boolean;
  capture: string[];
}

export function matchRoute(method: string, path: string): RouteMatch {
  for (const entry of compiled) {
    if (entry.method !== method) continue;
    const match = entry.regex.exec(path);
    if (!match) continue;
    const firstParam = match[1];
    return {
      route: `${API_PREFIX}${entry.pattern}`,
      category: entry.category,
      action: entry.action,
      message: entry.message,
      subject:
        entry.subject && firstParam ? { type: entry.subject, id: safeDecode(firstParam) } : null,
      quietOnSuccess: entry.quietOnSuccess ?? false,
      capture: entry.capture ?? [],
    };
  }
  const relative = path.startsWith(API_PREFIX) ? path.slice(API_PREFIX.length) : path;
  const category =
    categoryByPrefix.find(
      ([prefix]) => relative === prefix || relative.startsWith(`${prefix}/`),
    )?.[1] ?? 'system';
  return {
    route: null,
    category,
    action: `http.${method.toLowerCase()}`,
    message: `${method} ${path}`,
    subject: null,
    quietOnSuccess: false,
    capture: [],
  };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value).slice(0, 100);
  } catch {
    return value.slice(0, 100);
  }
}
