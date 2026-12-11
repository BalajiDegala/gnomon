import type { AccessCondition, AuthorizationGrant, PermissionCode } from '@gnomon/shared';
import type { Types } from 'mongoose';

import { Employee, type EmployeeDocument } from '../employees/employee.model.js';
import { DepartmentApprovalPolicy } from '../policies/department-approval-policy.model.js';
import { AccessRule, type AccessRuleDocument } from './access-rule.model.js';
import { employeeMatches } from './access-conditions.js';
import { Role, type RoleDocument } from './role.model.js';

/** A grant from an automatic rule, with the reason shown on "What can they do". */
export interface RuleGrant extends AuthorizationGrant {
  reason: string;
  ruleId: string;
}

type LoadedRule = AccessRuleDocument & { role: RoleDocument };

const CACHE_MS = 15_000;
let cache: { at: number; rules: Promise<LoadedRule[]> } | null = null;

/** Rules change rarely; they are re-read at most every 15 seconds (and after a save). */
export function clearAccessRuleCache(): void {
  cache = null;
}

async function loadRules(): Promise<LoadedRule[]> {
  const rules = await AccessRule.find({ enabled: true }).lean().exec();
  const roles = await Role.find({ _id: { $in: rules.map((rule) => rule.roleId) } })
    .lean()
    .exec();
  const byId = new Map(roles.map((role) => [String(role._id), role]));
  return rules.flatMap((rule) => {
    const role = byId.get(String(rule.roleId));
    return role ? [{ ...rule, role }] : [];
  });
}

function rules(): Promise<LoadedRule[]> {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const loading = loadRules();
    cache = { at: Date.now(), rules: loading };
    loading.catch(() => {
      cache = null;
    });
  }
  return cache.rules;
}

function grant(rule: LoadedRule, scope: AuthorizationGrant['scope'], reason: string): RuleGrant {
  return {
    roleCode: rule.role.code,
    permissions: rule.role.permissions as PermissionCode[],
    scope,
    reason,
    ruleId: String(rule._id),
  };
}

const departmentScope = (departments: string[]): AuthorizationGrant['scope'] => ({
  type: 'attributes',
  ids: [],
  conditions: [{ attribute: 'department', values: departments }] satisfies AccessCondition[],
});

/**
 * The roles a person gets from the automatic rules right now. Built-in rules:
 * everyone is an Employee; the reporting manager / department Approver 1 manages
 * those people; a department's Approver 2 pool approves its leave.
 */
export async function ruleGrantsFor(
  employee: Pick<EmployeeDocument, '_id'> & Partial<EmployeeDocument>,
): Promise<RuleGrant[]> {
  const active = await rules();
  if (active.length === 0) return [];
  const me: Types.ObjectId = employee._id;
  const grants: RuleGrant[] = [];
  const needsApprovals = active.some(
    (rule) => rule.builtIn === 'approver1_manager' || rule.builtIn === 'approver2_leave',
  );
  const [hasReports, policies] = needsApprovals
    ? await Promise.all([
        Employee.exists({ reportingManagerId: me, status: 'active' }),
        DepartmentApprovalPolicy.find({
          $or: [
            { approver1EmployeeId: me },
            { approver2EmployeeIds: me },
            { approver2EmployeeId: me },
          ],
        })
          .select({
            departmentName: 1,
            approver1EmployeeId: 1,
            approver2EmployeeIds: 1,
            approver2EmployeeId: 1,
            approvalSteps: 1,
          })
          .lean()
          .exec(),
      ])
    : [null, []];

  for (const rule of active) {
    switch (rule.builtIn) {
      case 'everyone_employee':
        grants.push(grant(rule, { type: 'self', ids: [String(me)] }, `Rule: ${rule.name}`));
        break;
      case 'approver1_manager': {
        if (hasReports) {
          grants.push(
            grant(
              rule,
              { type: 'direct_reports', ids: [] },
              `Rule: ${rule.name} (reporting manager of their team)`,
            ),
          );
        }
        const departments = policies
          .filter((policy) => policy.approver1EmployeeId?.equals(me))
          .map((policy) => policy.departmentName);
        if (departments.length) {
          grants.push(
            grant(
              rule,
              departmentScope(departments),
              `Rule: ${rule.name} (Approver 1 of ${departments.join(', ')})`,
            ),
          );
        }
        break;
      }
      case 'approver2_leave': {
        const departments = policies
          .filter(
            (policy) =>
              policy.approvalSteps === 2 &&
              (policy.approver2EmployeeIds?.some((id) => id.equals(me)) ||
                policy.approver2EmployeeId?.equals(me)),
          )
          .map((policy) => policy.departmentName);
        if (departments.length) {
          grants.push(
            grant(
              rule,
              departmentScope(departments),
              `Rule: ${rule.name} (Approver 2 of ${departments.join(', ')})`,
            ),
          );
        }
        break;
      }
      default: {
        if (!employeeMatches(employee, rule.appliesTo ?? [])) break;
        const reason = `Rule: ${rule.name}`;
        if (rule.scope === 'self')
          grants.push(grant(rule, { type: 'self', ids: [String(me)] }, reason));
        else if (rule.scope === 'company')
          grants.push(grant(rule, { type: 'company', ids: [] }, reason));
        else if (rule.scope === 'direct_reports') {
          grants.push(grant(rule, { type: 'direct_reports', ids: [] }, reason));
        } else if (rule.scope === 'own_department') {
          const department = employee.hrProfile?.departmentName;
          if (department) grants.push(grant(rule, departmentScope([department]), reason));
        } else if (rule.scopeConditions?.length) {
          grants.push(
            grant(rule, { type: 'attributes', ids: [], conditions: rule.scopeConditions }, reason),
          );
        }
      }
    }
  }
  return grants;
}
