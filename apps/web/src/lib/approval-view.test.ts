import type { OvertimeDayDto } from '@gnomon/shared';
import { describe, expect, it } from 'vitest';

import {
  buildApprovalExport,
  compOffRow,
  filterApprovals,
  nextApprovalSort,
  orderApprovals,
  type ApprovalRow,
} from './approval-view';

function row(overrides: Partial<ApprovalRow> & { id: string }): ApprovalRow {
  return {
    kind: 'leave',
    employeeName: 'Asha',
    employeeCode: 'E1',
    department: '',
    date: '2026-11-03',
    dateLabel: '2026-11-03',
    category: 'Casual',
    detail: 'Full day',
    amount: 1,
    amountLabel: '1',
    carry: '',
    reason: 'Family',
    status: 'approved',
    stage: 'Approved',
    submittedAt: '2026-11-01T00:00:00.000Z',
    myDecision: 'approved',
    myDecidedAt: '2026-11-02T00:00:00.000Z',
    myComment: '',
    ...overrides,
  };
}

const rows = [
  row({ id: '1' }),
  row({
    id: '2',
    employeeName: 'Ravi',
    category: 'Sick',
    date: '2026-10-05',
    myDecision: 'rejected',
    stage: 'Rejected',
  }),
];
const none = {
  search: '',
  stages: [],
  categories: [],
  decisions: [],
  departments: [],
  dateFrom: '',
  dateTo: '',
};

describe('approval view', () => {
  it('filters by category, decision, and date range', () => {
    expect(filterApprovals(rows, { ...none, categories: ['Sick'] }).map((r) => r.id)).toEqual([
      '2',
    ]);
    expect(filterApprovals(rows, { ...none, decisions: ['Approved'] }).map((r) => r.id)).toEqual([
      '1',
    ]);
    expect(filterApprovals(rows, { ...none, dateFrom: '2026-11-01' }).map((r) => r.id)).toEqual([
      '1',
    ]);
  });

  it('groups months newest first and sorts within groups', () => {
    const ordered = orderApprovals(rows, [{ key: 'employee', direction: 'asc' }], 'month');
    expect(ordered.map((r) => r.id)).toEqual(['1', '2']);
  });

  it('adds a sort level on shift+click', () => {
    expect(
      nextApprovalSort([{ key: 'submitted', direction: 'asc' }], 'employee', true),
    ).toHaveLength(2);
  });

  it('exports in the given column order', () => {
    const csv = buildApprovalExport(rows.slice(0, 1), 'leave', ['decision', 'employee'], 'none');
    expect(csv.headers).toEqual(['Your decision', 'Your comment', 'Employee', 'Employee code']);
    expect(csv.rows[0]).toEqual(['Approved', null, 'Asha', 'E1']);
  });
});

describe('comp off rows', () => {
  const day: OvertimeDayDto = {
    id: 'd1',
    employeeId: 'p1',
    employeeCode: 'E9',
    employeeDisplayName: 'Omar',
    departmentName: 'Pipeline',
    workDate: '2026-12-14',
    dayKind: 'working',
    workedMinutes: 1080,
    normalMinutes: 540,
    extraMinutes: 540,
    earnedDays: 1,
    continuous: true,
    carryMinutes: 120,
    carryDate: '2026-12-15',
    carryStatus: 'requested',
    carryUseMinutes: 120,
    nextDayMinutes: 420,
    carryRegularisationId: null,
    status: 'applied',
    requestedDays: 1,
    grantedDays: null,
    autoGranted: false,
    approvalSteps: 2,
    currentStep: 2,
    approver1Name: 'Eva',
    approver2Names: [],
    reason: 'Release',
    decisions: [
      {
        step: 1,
        decision: 'approved',
        actorEmployeeId: 'eva',
        actorDisplayName: 'Eva',
        comment: 'ok',
        days: 1,
        decidedAt: '2026-12-16T05:00:00.000Z',
      },
    ],
    requestedAt: '2026-12-16T04:00:00.000Z',
    decidedAt: null,
  };

  it('shows the hours, carry-forward, stage and own decision', () => {
    expect(compOffRow(day, 'eva')).toMatchObject({
      detail: '18 h (9 h extra)',
      carry: '2 h (Sent for approval)',
      stage: 'Approver 2 of 2',
      amount: 1,
      myDecision: 'approved',
    });
    expect(compOffRow(day, 'other').myDecision).toBeNull();
  });

  it('shows what was granted and filters by department', () => {
    const granted = compOffRow({ ...day, status: 'granted_by_admin', grantedDays: 1.5 }, 'eva');
    expect(granted).toMatchObject({ amount: 1.5, stage: 'Granted by admin', status: 'approved' });
    const list = [granted, row({ id: 'x' })];
    expect(filterApprovals(list, { ...none, departments: ['Pipeline'] })).toEqual([granted]);
    expect(
      buildApprovalExport([granted], 'comp-off', ['department', 'amount', 'carry'], 'none'),
    ).toEqual({
      headers: ['Department', 'Comp off (days)', 'Carry-forward'],
      rows: [['Pipeline', 1.5, '2 h (Sent for approval)']],
    });
  });
});
