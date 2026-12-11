import type { AccessCondition } from '@gnomon/shared';
import { Types, type QueryFilter } from 'mongoose';

import type { EmployeeDocument } from '../employees/employee.model.js';

/** Where each attribute lives on a person, and whether its values are ids. */
const attributeFields: Record<AccessCondition['attribute'], { path: string; ids: boolean }> = {
  department: { path: 'hrProfile.departmentName', ids: false },
  designation: { path: 'hrProfile.designation', ids: false },
  location: { path: 'locationId', ids: true },
  employmentType: { path: 'employmentType', ids: false },
  probationStatus: { path: 'probationStatus', ids: false },
  profileSource: { path: 'profileSource', ids: false },
  reportingManager: { path: 'reportingManagerId', ids: true },
  employee: { path: '_id', ids: true },
};

function idValues(values: string[]): Types.ObjectId[] {
  return values.filter(Types.ObjectId.isValid).map((value) => new Types.ObjectId(value));
}

/** People matching every condition, as a query on employees. */
export function conditionsFilter(conditions: AccessCondition[]): QueryFilter<EmployeeDocument> {
  if (conditions.length === 0) return {};
  const parts = conditions.map((condition) => {
    const field = attributeFields[condition.attribute];
    const values = field.ids ? idValues(condition.values) : condition.values;
    return { [field.path]: { $in: values } } as QueryFilter<EmployeeDocument>;
  });
  return parts.length === 1 ? parts[0]! : { $and: parts };
}

function valueAt(employee: Record<string, unknown>, path: string): string | null {
  let current: unknown = employee;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return null;
    current = (current as Record<string, unknown>)[key];
  }
  if (current === null || current === undefined) return null;
  return String(current);
}

/** Whether one person matches every condition (no conditions: everyone). */
export function employeeMatches(
  employee: Pick<EmployeeDocument, '_id'> & Partial<EmployeeDocument>,
  conditions: AccessCondition[],
): boolean {
  return conditions.every((condition) => {
    const value = valueAt(
      employee as unknown as Record<string, unknown>,
      attributeFields[condition.attribute].path,
    );
    return value !== null && condition.values.includes(value);
  });
}

/** Team-level roles: they act for their own people, never as the HR step. */
export const teamRoleCodes = new Set([
  'EMPLOYEE',
  'REPORTING_MANAGER',
  'LEAVE_APPROVER',
  'SHOW_MANAGER',
]);

/** Whether a grant's scope includes this person (shows are not resolved here). */
export function grantCovers(
  grant: { scope: { type: string; ids: string[]; conditions?: AccessCondition[] } },
  employee: Pick<EmployeeDocument, '_id'> & Partial<EmployeeDocument>,
  viewerEmployeeId: string,
): boolean {
  const { scope } = grant;
  const id = String(employee._id);
  switch (scope.type) {
    case 'company':
      return true;
    case 'self':
      return id === viewerEmployeeId;
    case 'direct_reports':
      return (
        String(employee.reportingManagerId) === viewerEmployeeId &&
        (scope.ids.length === 0 || scope.ids.includes(id))
      );
    case 'department':
      return Boolean(employee.departmentId && scope.ids.includes(String(employee.departmentId)));
    case 'location':
      return Boolean(employee.locationId && scope.ids.includes(String(employee.locationId)));
    case 'attributes':
      return Boolean(scope.conditions?.length) && employeeMatches(employee, scope.conditions!);
    default:
      return false;
  }
}
