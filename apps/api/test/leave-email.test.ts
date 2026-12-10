import { describe, expect, it } from 'vitest';

import {
  leaveEmailContent,
  leaveEmailRecipients,
} from '../src/modules/leaves/leave-email.service.js';

const people = {
  applicant: { email: 'asha@example.test' },
  approver1: { email: 'lead@example.test' },
  approver2s: [{ email: 'hod1@example.test' }, { email: 'hod2@example.test' }],
  reportingManager: { email: 'manager@example.test' },
  additional: ['HR@example.test'],
};

describe('leave email recipients', () => {
  it('ask Approver 1 on submit and copy the applicant, manager and extras', () => {
    expect(leaveEmailRecipients({ ...people, event: 'submitted', approvalSteps: 2 })).toEqual({
      to: ['lead@example.test'],
      cc: ['asha@example.test', 'manager@example.test', 'hr@example.test'],
    });
  });

  it('ask the Approver 2 pool at stage 2', () => {
    const { to, cc } = leaveEmailRecipients({ ...people, event: 'stage2', approvalSteps: 2 });
    expect(to).toEqual(['hod1@example.test', 'hod2@example.test']);
    expect(cc).toEqual([
      'asha@example.test',
      'lead@example.test',
      'manager@example.test',
      'hr@example.test',
    ]);
  });

  it('tell the applicant the outcome and copy every approver', () => {
    const { to, cc } = leaveEmailRecipients({ ...people, event: 'approved', approvalSteps: 2 });
    expect(to).toEqual(['asha@example.test']);
    expect(cc).toContain('hod1@example.test');
    expect(cc).toContain('lead@example.test');
    // One-stage routes do not copy a stage-2 pool.
    expect(
      leaveEmailRecipients({ ...people, event: 'rejected', approvalSteps: 1 }).cc,
    ).not.toContain('hod1@example.test');
  });

  it('list each address once when the manager is also Approver 1', () => {
    const { to, cc } = leaveEmailRecipients({
      ...people,
      reportingManager: { email: 'LEAD@example.test' },
      additional: [],
      event: 'submitted',
      approvalSteps: 1,
    });
    expect(to).toEqual(['lead@example.test']);
    expect(cc).toEqual(['asha@example.test']);
  });

  it('send to the copied people when the approver has no email', () => {
    expect(
      leaveEmailRecipients({
        ...people,
        approver1: null,
        additional: [],
        event: 'submitted',
        approvalSteps: 1,
      }),
    ).toEqual({ to: ['asha@example.test', 'manager@example.test'], cc: [] });
  });
});

describe('leave email content', () => {
  it('describes the leave without the private reason', () => {
    const { subject, text } = leaveEmailContent({
      event: 'submitted',
      employeeName: 'Asha Rao',
      employeeCode: 'DDI0101',
      request: {
        leaveType: 'casual',
        casualKind: 'sick',
        startDate: '2026-12-04',
        endDate: '2026-12-07',
        requestedDays: 4,
        unforeseen: false,
        medicalCertificateRequired: true,
        sandwichDates: ['2026-12-05', '2026-12-06'],
      },
      webOrigin: 'http://localhost:8081',
    });
    expect(subject).toBe('Leave request from Asha Rao');
    expect(text).toContain('Sick leave, 2026-12-04 to 2026-12-07 (4 days)');
    expect(text).toContain('A medical certificate is required.');
    expect(text).toContain('http://localhost:8081/leave-approvals');
  });
});
