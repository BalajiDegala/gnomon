import type {
  ApproverSource,
  AuthUser,
  EffectiveApproversDto,
  UpdateApproversRequest,
  UpdateApproversResult,
} from '@gnomon/shared';
import { Types, type AnyBulkWriteOperation } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import {
  DepartmentApprovalPolicy,
  type DepartmentApprovalPolicyDocument,
} from '../policies/department-approval-policy.model.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { Employee, type EmployeeDocument } from './employee.model.js';
import { buildEmployeeScopeFilter } from './employee-scope.service.js';

type Policy = Pick<
  DepartmentApprovalPolicyDocument,
  | 'departmentName'
  | 'approvalSteps'
  | 'approver1EmployeeId'
  | 'approver2EmployeeId'
  | 'approver2EmployeeIds'
>;
type PersonForApprovers = Pick<EmployeeDocument, '_id' | 'reportingManagerId'> &
  Partial<Pick<EmployeeDocument, 'hrProfile' | 'approverSetup'>>;

export interface ResolvedApprovers {
  source: ApproverSource;
  locked: boolean;
  approvalSteps: 1 | 2;
  approver1EmployeeId: Types.ObjectId | null;
  approver2EmployeeIds: Types.ObjectId[];
}

function policyPool(policy: Policy | null | undefined): Types.ObjectId[] {
  if (!policy || policy.approvalSteps !== 2) return [];
  if (policy.approver2EmployeeIds?.length) return policy.approver2EmployeeIds;
  return policy.approver2EmployeeId ? [policy.approver2EmployeeId] : [];
}

/**
 * The approvers that apply to a person:
 * - users.csv or Manual: Approver 1 (and an Approver 2 pool if given) stored on
 *   the person; without their own pool, the department's pool is used;
 * - Department (the default): the department's Approver 1 and pool; when the
 *   department has none yet, the person's existing reporting manager.
 */
export function resolveApprovers(
  employee: PersonForApprovers,
  policy: Policy | null | undefined,
): ResolvedApprovers {
  const setup = employee.approverSetup;
  const locked = Boolean(setup?.locked);
  const notSelf = (id: Types.ObjectId) => !id.equals(employee._id);
  if (setup && setup.source !== 'department' && setup.approver1EmployeeId) {
    const ownPool = (setup.approver2EmployeeIds ?? []).filter(notSelf);
    const pool = (ownPool.length ? ownPool : policyPool(policy)).filter(notSelf);
    return {
      source: setup.source,
      locked,
      approvalSteps: pool.length ? 2 : 1,
      approver1EmployeeId: setup.approver1EmployeeId,
      approver2EmployeeIds: pool,
    };
  }
  const pool = policyPool(policy).filter(notSelf);
  return {
    source: 'department',
    locked,
    approvalSteps: policy?.approvalSteps === 2 ? 2 : 1,
    approver1EmployeeId:
      policy?.approver1EmployeeId ??
      employee.hrProfile?.approver1EmployeeId ??
      employee.reportingManagerId ??
      null,
    approver2EmployeeIds: pool,
  };
}

export async function loadPolicies(): Promise<Map<string, Policy>> {
  const policies = await DepartmentApprovalPolicy.find()
    .select({
      departmentName: 1,
      approvalSteps: 1,
      approver1EmployeeId: 1,
      approver2EmployeeId: 1,
      approver2EmployeeIds: 1,
    })
    .lean()
    .exec();
  return new Map(policies.map((policy) => [policy.departmentName, policy]));
}

export async function resolveApproversFor(
  employee: PersonForApprovers,
): Promise<ResolvedApprovers> {
  const department = employee.hrProfile?.departmentName;
  const policy = department
    ? await DepartmentApprovalPolicy.findOne({ departmentName: department }).lean().exec()
    : null;
  return resolveApprovers(employee, policy);
}

/** Approvers with names, for the People page. */
export async function effectiveApproversFor(
  employees: PersonForApprovers[],
): Promise<Map<string, EffectiveApproversDto>> {
  const policies = await loadPolicies();
  const resolved = employees.map((employee) => ({
    employee,
    approvers: resolveApprovers(
      employee,
      policies.get(employee.hrProfile?.departmentName ?? '') ?? null,
    ),
  }));
  const ids = new Set<string>();
  for (const { approvers } of resolved) {
    if (approvers.approver1EmployeeId) ids.add(String(approvers.approver1EmployeeId));
    for (const id of approvers.approver2EmployeeIds) ids.add(String(id));
  }
  const people = await Employee.find({ _id: { $in: [...ids] } })
    .select({ employeeCode: 1, firstName: 1, lastName: 1, 'hrProfile.fullName': 1 })
    .lean()
    .exec();
  const ref = new Map(
    people.map((person) => [
      String(person._id),
      {
        id: String(person._id),
        employeeCode: person.employeeCode,
        displayName: person.hrProfile?.fullName ?? `${person.firstName} ${person.lastName}`.trim(),
      },
    ]),
  );
  return new Map(
    resolved.map(({ employee, approvers }) => [
      String(employee._id),
      {
        source: approvers.source,
        locked: approvers.locked,
        approvalSteps: approvers.approvalSteps,
        approver1: approvers.approver1EmployeeId
          ? (ref.get(String(approvers.approver1EmployeeId)) ?? null)
          : null,
        approver2: approvers.approver2EmployeeIds.flatMap((id) => ref.get(String(id)) ?? []),
      },
    ]),
  );
}

/**
 * Keeps everyone's reporting manager equal to their effective Approver 1, so
 * timecard, regularisation and team views follow the same person as leave.
 */
export async function syncReportingManagers(
  employeeIds?: Array<Types.ObjectId | string>,
): Promise<number> {
  const policies = await loadPolicies();
  const employees = await Employee.find({
    status: 'active',
    ...(employeeIds
      ? { _id: { $in: employeeIds.map((id) => new Types.ObjectId(String(id))) } }
      : {}),
  })
    .select({ reportingManagerId: 1, hrProfile: 1, approverSetup: 1 })
    .lean()
    .exec();
  const writes: AnyBulkWriteOperation<EmployeeDocument>[] = [];
  for (const employee of employees) {
    const { approver1EmployeeId } = resolveApprovers(
      employee,
      policies.get(employee.hrProfile?.departmentName ?? '') ?? null,
    );
    const manager =
      approver1EmployeeId && !approver1EmployeeId.equals(employee._id) ? approver1EmployeeId : null;
    if (!manager) continue;
    if (employee.reportingManagerId?.equals(manager)) continue;
    writes.push({
      updateOne: {
        filter: { _id: employee._id },
        update: { $set: { reportingManagerId: manager } },
      },
    });
  }
  if (writes.length) await Employee.bulkWrite(writes, { ordered: false });
  return writes.length;
}

/**
 * One-time setup for people who have no approver setup yet: when their
 * users.csv approver differs from the department's, keep it as a CSV override;
 * otherwise follow the department.
 */
export async function ensureApproverSetup(): Promise<number> {
  const pending = await Employee.find({ approverSetup: null })
    .select({ hrProfile: 1 })
    .lean()
    .exec();
  if (pending.length === 0) return 0;
  const policies = await loadPolicies();
  const writes: AnyBulkWriteOperation<EmployeeDocument>[] = pending.map((employee) => {
    const policy = policies.get(employee.hrProfile?.departmentName ?? '');
    const own1 = employee.hrProfile?.approver1EmployeeId ?? null;
    const own2 = employee.hrProfile?.approver2EmployeeId ?? null;
    const sameAsDepartment =
      !own1 ||
      (policy?.approver1EmployeeId?.equals(own1) &&
        (!own2 || policyPool(policy).some((id) => id.equals(own2))));
    const setup = sameAsDepartment
      ? departmentSetup(false)
      : {
          source: 'users_csv' as const,
          approver1EmployeeId: own1,
          approver2EmployeeIds: own2 ? [own2] : [],
          locked: false,
          updatedAt: new Date(),
          updatedByUserId: null,
        };
    return {
      updateOne: { filter: { _id: employee._id }, update: { $set: { approverSetup: setup } } },
    };
  });
  await Employee.bulkWrite(writes, { ordered: false });
  return writes.length;
}

export function departmentSetup(locked: boolean, by: Types.ObjectId | null = null) {
  return {
    source: 'department' as const,
    approver1EmployeeId: null,
    approver2EmployeeIds: [],
    locked,
    updatedAt: new Date(),
    updatedByUserId: by,
  };
}

/** People page: set approvers by hand, go back to the department, or keep/unkeep. */
export async function updateApprovers(
  user: AuthUser,
  input: UpdateApproversRequest,
): Promise<UpdateApproversResult> {
  const scope = await buildEmployeeScopeFilter(user, ['approvers:manage']);
  const ids = [...new Set(input.employeeIds)].map((id) => new Types.ObjectId(id));
  const people = await Employee.find({ $and: [scope, { _id: { $in: ids } }] })
    .select({ employeeCode: 1, firstName: 1, lastName: 1, hrProfile: 1, approverSetup: 1 })
    .exec();
  const skipped: UpdateApproversResult['skipped'] = [];
  const found = new Set(people.map((person) => String(person._id)));
  for (const id of input.employeeIds) {
    if (!found.has(id)) skipped.push({ id, name: id, reason: 'Not found or outside your access' });
  }

  let approver1: Types.ObjectId | null = null;
  let approver2: Types.ObjectId[] = [];
  if (input.action === 'set') {
    approver1 = new Types.ObjectId(input.approver1EmployeeId!);
    approver2 = [...new Set(input.approver2EmployeeIds)].map((id) => new Types.ObjectId(id));
    const count = await Employee.countDocuments({
      _id: { $in: [approver1, ...approver2] },
      status: 'active',
    });
    if (count !== 1 + approver2.filter((id) => !id.equals(approver1!)).length) {
      throw new HttpError(400, 'Approvers must be active people', 'INVALID_APPROVER');
    }
  }

  const by = new Types.ObjectId(user.id);
  let updated = 0;
  for (const person of people) {
    const name = person.hrProfile?.fullName ?? `${person.firstName} ${person.lastName}`.trim();
    const current = person.approverSetup;
    if (input.action === 'set') {
      if (approver1!.equals(person._id)) {
        skipped.push({ id: String(person._id), name, reason: 'Cannot be their own Approver 1' });
        continue;
      }
      person.approverSetup = {
        source: 'manual',
        approver1EmployeeId: approver1,
        approver2EmployeeIds: approver2.filter((id) => !id.equals(person._id)),
        locked: input.lock || Boolean(current?.locked),
        updatedAt: new Date(),
        updatedByUserId: by,
      };
    } else if (input.action === 'reset') {
      person.approverSetup = departmentSetup(false, by);
    } else {
      person.approverSetup = {
        ...(current ?? departmentSetup(false)),
        approver2EmployeeIds: current?.approver2EmployeeIds ?? [],
        locked: input.action === 'lock',
        updatedAt: new Date(),
        updatedByUserId: by,
      };
    }
    person.markModified('approverSetup');
    await person.save();
    updated += 1;
  }
  await syncReportingManagers(people.map((person) => person._id));
  recordEvent({
    category: 'employee',
    action: `approvers.${input.action}`,
    severity: 'info',
    message: `Approvers ${input.action === 'set' ? 'set by hand' : input.action === 'reset' ? 'reset to the department' : input.action === 'lock' ? 'kept as they are' : 'no longer kept'} for ${updated} people`,
    subject: { type: 'employee', id: null, employeeCode: null, label: `${updated} people` },
  });
  return { updated, skipped };
}
