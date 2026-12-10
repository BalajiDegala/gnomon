import type { Types } from 'mongoose';

import { env } from '../../config/env.js';
import { Employee, type EmployeeDocument } from '../employees/employee.model.js';
import { DepartmentApprovalPolicy } from '../policies/department-approval-policy.model.js';
import { sendMail } from '../settings/smtp.service.js';
import type { LeaveRequestDocument } from './leave.model.js';

export type LeaveEmailEvent = 'submitted' | 'stage2' | 'approved' | 'rejected' | 'cancelled';

interface Person {
  email: string | null | undefined;
}

/**
 * Who is emailed about a leave request. Nobody has to configure this: the
 * person who applied, Approver 1, the Approver 2 pool and the applicant's
 * reporting manager are included automatically. A department's "additional
 * recipients" are copied on every email.
 *
 * `to` is whoever must act (or, for an outcome, the applicant); everyone else
 * is copied. Each address appears once.
 */
export function leaveEmailRecipients(input: {
  event: LeaveEmailEvent;
  applicant: Person;
  approver1: Person | null;
  approver2s: Person[];
  reportingManager: Person | null;
  additional: string[];
  /** Two-stage requests copy the Approver 2 pool on the outcome. */
  approvalSteps: 1 | 2;
  /** Cancelled while waiting for stage 2. */
  cancelledAtStage2?: boolean;
}): { to: string[]; cc: string[] } {
  const email = (person: Person | null | undefined) => person?.email?.trim().toLowerCase() || null;
  const list = (people: Array<Person | null | undefined>) =>
    people.map(email).filter((value): value is string => Boolean(value));
  const applicant = list([input.applicant]);
  const approver1 = list([input.approver1]);
  const approver2s = list(input.approver2s);
  const manager = list([input.reportingManager]);
  const additional = input.additional.map((value) => value.trim().toLowerCase()).filter(Boolean);

  let to: string[];
  let cc: string[];
  switch (input.event) {
    case 'submitted':
      to = approver1;
      cc = [...applicant, ...manager];
      break;
    case 'stage2':
      to = approver2s;
      cc = [...applicant, ...approver1, ...manager];
      break;
    case 'approved':
    case 'rejected':
      to = applicant;
      cc = [...approver1, ...(input.approvalSteps === 2 ? approver2s : []), ...manager];
      break;
    case 'cancelled':
      to = input.cancelledAtStage2 ? [...approver2s, ...approver1] : approver1;
      cc = [...applicant, ...manager];
      break;
  }
  const uniqueTo = [...new Set(to)];
  const uniqueCc = [...new Set([...cc, ...additional])].filter(
    (value) => !uniqueTo.includes(value),
  );
  // With nobody to act (e.g. no email on file), send to the copied people instead.
  return uniqueTo.length > 0 ? { to: uniqueTo, cc: uniqueCc } : { to: uniqueCc, cc: [] };
}

const typeLabels: Record<string, string> = {
  casual: 'Casual/Sick',
  earned: 'Privilege',
  comp_off: 'Comp off',
  unpaid: 'Unpaid',
};

function fullName(employee: Pick<EmployeeDocument, 'firstName' | 'lastName' | 'hrProfile'>) {
  return employee.hrProfile?.fullName || `${employee.firstName} ${employee.lastName}`.trim();
}

/** Subject and body; the employee's private reason is never included. */
export function leaveEmailContent(input: {
  event: LeaveEmailEvent;
  employeeName: string;
  employeeCode: string;
  request: Pick<
    LeaveRequestDocument,
    | 'leaveType'
    | 'casualKind'
    | 'startDate'
    | 'endDate'
    | 'requestedDays'
    | 'unforeseen'
    | 'medicalCertificateRequired'
    | 'sandwichDates'
  >;
  actorName?: string;
  comment?: string;
  webOrigin: string;
}): { subject: string; text: string } {
  const { request } = input;
  const type =
    request.leaveType === 'casual' && request.casualKind === 'sick'
      ? 'Sick'
      : (typeLabels[request.leaveType] ?? request.leaveType);
  const dates =
    request.startDate === request.endDate
      ? request.startDate
      : `${request.startDate} to ${request.endDate}`;
  const summary = `${type} leave, ${dates} (${request.requestedDays} day${request.requestedDays === 1 ? '' : 's'})`;
  const who = `${input.employeeName} (${input.employeeCode})`;
  const headline: Record<LeaveEmailEvent, [string, string]> = {
    submitted: [
      `Leave request from ${input.employeeName}`,
      `${who} applied for leave and it is waiting for Approver 1.`,
    ],
    stage2: [
      `Leave request from ${input.employeeName}: second approval needed`,
      `${who}'s leave was approved at stage 1${input.actorName ? ` by ${input.actorName}` : ''} and is waiting for the second approval.`,
    ],
    approved: [
      `Leave approved: ${input.employeeName}`,
      `${who}'s leave was approved${input.actorName ? ` by ${input.actorName}` : ''}.`,
    ],
    rejected: [
      `Leave rejected: ${input.employeeName}`,
      `${who}'s leave was rejected${input.actorName ? ` by ${input.actorName}` : ''}.`,
    ],
    cancelled: [`Leave cancelled: ${input.employeeName}`, `${who} cancelled their leave request.`],
  };
  const [subject, opening] = headline[input.event];
  const notes = [
    request.unforeseen ? 'Applied at short notice for unforeseen circumstances.' : null,
    request.medicalCertificateRequired ? 'A medical certificate is required.' : null,
    request.sandwichDates?.length
      ? `Unplanned leave: ${request.sandwichDates.length} weekly off/holiday day(s) counted.`
      : null,
  ].filter(Boolean);
  const link =
    input.event === 'submitted' || input.event === 'stage2'
      ? `${input.webOrigin}/leave-approvals`
      : `${input.webOrigin}/leave`;
  const text = [
    opening,
    '',
    summary,
    ...notes,
    ...(input.comment ? ['', `Comment: ${input.comment}`] : []),
    '',
    `Open Gnomon: ${link}`,
  ].join('\n');
  return { subject, text };
}

/**
 * Emails everyone involved in a leave request about a change. Never throws and
 * is not awaited by callers, so email problems cannot affect leave actions.
 */
export async function sendLeaveEmail(
  request: LeaveRequestDocument,
  event: LeaveEmailEvent,
  extra: { actorName?: string; comment?: string; cancelledAtStage2?: boolean } = {},
): Promise<void> {
  try {
    const approver2Ids: Types.ObjectId[] = request.approver2EmployeeIds?.length
      ? request.approver2EmployeeIds
      : request.approver2EmployeeId
        ? [request.approver2EmployeeId]
        : [];
    const applicant = await Employee.findById(request.employeeId).lean().exec();
    if (!applicant) return;
    const ids = [
      request.managerEmployeeId,
      ...approver2Ids,
      ...(applicant.reportingManagerId ? [applicant.reportingManagerId] : []),
    ];
    const people = await Employee.find({ _id: { $in: ids }, status: 'active' })
      .select({ email: 1 })
      .lean()
      .exec();
    const byId = new Map(people.map((person) => [String(person._id), person]));
    const department = applicant.hrProfile?.departmentName
      ? await DepartmentApprovalPolicy.findOne({
          departmentName: applicant.hrProfile.departmentName,
        })
          .select({ emailTriggers: 1 })
          .lean()
          .exec()
      : null;
    const { to, cc } = leaveEmailRecipients({
      event,
      applicant,
      approver1: byId.get(String(request.managerEmployeeId)) ?? null,
      approver2s: approver2Ids.flatMap((id) => byId.get(String(id)) ?? []),
      reportingManager: applicant.reportingManagerId
        ? (byId.get(String(applicant.reportingManagerId)) ?? null)
        : null,
      additional: department?.emailTriggers ?? [],
      approvalSteps: request.approvalSteps ?? 1,
      cancelledAtStage2: extra.cancelledAtStage2,
    });
    if (to.length === 0) return;
    const content = leaveEmailContent({
      event,
      employeeName: fullName(applicant),
      employeeCode: applicant.employeeCode,
      request,
      actorName: extra.actorName,
      comment: extra.comment,
      webOrigin: env.WEB_ORIGIN,
    });
    await sendMail({ to, cc, ...content });
  } catch {
    // Email is best effort; the in-app notification has already been recorded.
  }
}
