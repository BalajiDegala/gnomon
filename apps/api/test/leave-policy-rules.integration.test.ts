import type { AuthUser } from '@gnomon/shared';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * MongoDB-backed checks for the Leave Policy v3.0 rules and leave documents
 * (medical certificates). Runs only with GNOMON_IMPORT_TEST_MONGODB_URI set to
 * an isolated gnomon_import_changes_*test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function rulesUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_leave_rules_test`;
  return url.toString();
}

const pdf = Buffer.from('%PDF-1.4\n% medical certificate\n%%EOF\n');

describe.skipIf(!baseUri)('leave policy rules with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let LeaveBalance: typeof import('../src/modules/leaves/leave.model.js').LeaveBalance;
  let LeaveAttachment: typeof import('../src/modules/leaves/leave-attachment.model.js').LeaveAttachment;
  let leaves: typeof import('../src/modules/leaves/leave.service.js');
  let attachments: typeof import('../src/modules/leaves/leave-attachment.service.js');
  let policy: typeof import('../src/modules/leave-policy/leave-policy.service.js');

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ LeaveBalance } = await import('../src/modules/leaves/leave.model.js'));
    ({ LeaveAttachment } = await import('../src/modules/leaves/leave-attachment.model.js'));
    leaves = await import('../src/modules/leaves/leave.service.js');
    attachments = await import('../src/modules/leaves/leave-attachment.service.js');
    policy = await import('../src/modules/leave-policy/leave-policy.service.js');
    await mongoose.connect(rulesUri(baseUri!));
    await mongoose.connection.dropDatabase();
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  const person = (employeeCode: string, extra: Record<string, unknown> = {}) =>
    Employee.create({
      employeeCode,
      firstName: employeeCode,
      lastName: 'Test',
      email: `${employeeCode.toLowerCase()}@example.test`,
      timezone: 'Asia/Kolkata',
      status: 'active',
      profileSource: 'manual',
      ...extra,
    });

  const authUser = (employeeId: Types.ObjectId, permissions: string[] = ['leave:create']) =>
    ({
      id: String(new Types.ObjectId()),
      employeeId: String(employeeId),
      employeeCode: 'X',
      displayName: 'Tester',
      email: 'tester@example.test',
      permissions,
      scopes: [],
      grants: [],
    }) as AuthUser;

  async function savePolicy(rules: Record<string, unknown>) {
    const current = await policy.getLeavePolicy();
    const { updatedAt: _updatedAt, ...settings } = current;
    return policy.updateLeavePolicy(String(new Types.ObjectId()), {
      ...settings,
      rules: { ...settings.rules, ...rules },
    });
  }

  it('keeps every rule off until switched on, and saves rules', async () => {
    expect((await policy.getLeavePolicy()).rules.earnedAdvanceNotice.enabled).toBe(false);
    const saved = await savePolicy({ earnedAdvanceNotice: { enabled: true, days: 7 } });
    expect(saved.rules.earnedAdvanceNotice).toEqual({ enabled: true, days: 7 });
    expect(saved.rules.sickCertificate.enabled).toBe(false);
  });

  it('counts sandwiched days on unplanned sick leave and takes a medical certificate', async () => {
    const manager = await person('MGR1');
    const employee = await person('EMP1', { reportingManagerId: manager._id });
    await LeaveBalance.create({
      employeeId: employee._id,
      leaveType: 'casual',
      year: 2026,
      entitledDays: 10,
      adjustedDays: 0,
    });
    await savePolicy({
      sandwichUnplannedLeave: true,
      sickCertificate: { enabled: true, afterDays: 2 },
    });
    const owner = authUser(employee._id);

    // Applied on Friday 4 Dec for Fri-Mon: the weekend is sandwiched -> 4 days.
    const request = await leaves.createLeave(
      owner,
      {
        leaveType: 'casual',
        casualKind: 'sick',
        startDate: '2026-12-04',
        endDate: '2026-12-07',
        dayPart: 'full_day',
        reason: 'Fever and rest',
      },
      new Date('2026-12-04T05:00:00.000Z'),
    );
    expect(request.requestedDays).toBe(4);
    expect(request.sandwichDates).toEqual(['2026-12-05', '2026-12-06']);
    expect(request.medicalCertificateRequired).toBe(true);

    const withFile = await attachments.addLeaveAttachment(owner, request.id, {
      fileName: 'certificate.pdf',
      data: pdf,
    });
    expect(withFile.attachments).toHaveLength(1);
    expect(withFile.attachments[0]).toMatchObject({
      fileName: 'certificate.pdf',
      contentType: 'application/pdf',
    });

    // The approver can open it; an unrelated colleague cannot.
    const content = await attachments.getLeaveAttachment(
      authUser(manager._id, ['leave:approve']),
      request.id,
      withFile.attachments[0]!.id,
    );
    expect(Buffer.from(content.dataBase64, 'base64').equals(pdf)).toBe(true);
    const colleague = await person('EMP2');
    await expect(
      attachments.getLeaveAttachment(
        authUser(colleague._id),
        request.id,
        withFile.attachments[0]!.id,
      ),
    ).rejects.toThrow(/cannot view/);

    // Only real PDFs / images, and only by the employee.
    await expect(
      attachments.addLeaveAttachment(owner, request.id, {
        fileName: 'virus.pdf',
        data: Buffer.from('MZ not a pdf'),
      }),
    ).rejects.toThrow(/PDF, JPG or PNG/);
    await expect(
      attachments.addLeaveAttachment(authUser(manager._id), request.id, {
        fileName: 'x.pdf',
        data: pdf,
      }),
    ).rejects.toThrow(/Only the employee/);

    const removed = await attachments.removeLeaveAttachment(
      owner,
      request.id,
      withFile.attachments[0]!.id,
    );
    expect(removed.attachments).toHaveLength(0);
    expect(await LeaveAttachment.countDocuments()).toBe(0);
  });

  it('refuses short-notice privilege leave unless unforeseen', async () => {
    const manager = await person('MGR2');
    const employee = await person('EMP3', {
      reportingManagerId: manager._id,
      probationStatus: 'confirmed',
    });
    await LeaveBalance.create({
      employeeId: employee._id,
      leaveType: 'earned',
      year: 2026,
      entitledDays: 10,
      adjustedDays: 0,
    });
    await savePolicy({ earnedAdvanceNotice: { enabled: true, days: 7 } });
    const input = {
      leaveType: 'earned' as const,
      startDate: '2026-12-08',
      endDate: '2026-12-08',
      dayPart: 'full_day' as const,
      reason: 'Family function',
    };
    const now = new Date('2026-12-03T05:00:00.000Z');
    await expect(leaves.createLeave(authUser(employee._id), input, now)).rejects.toThrow(
      /at least 7 days in advance/,
    );
    const request = await leaves.createLeave(
      authUser(employee._id),
      { ...input, unforeseen: true },
      now,
    );
    expect(request.unforeseen).toBe(true);
  });

  it('credits a new joiner pro-rata and stops privilege leave at the limit', async () => {
    await person('JOIN', { joiningDate: '2026-09-10', probationStatus: 'confirmed' });
    const full = await person('FULL', { joiningDate: '2025-01-01', probationStatus: 'confirmed' });
    await LeaveBalance.create({
      employeeId: full._id,
      leaveType: 'earned',
      year: 2026,
      entitledDays: 59.5,
      adjustedDays: 0,
    });
    await savePolicy({
      proRataJoiningMonth: true,
      earnedBalanceCap: { enabled: true, maxDays: 60 },
    });
    const preview = await policy.runMonthlyCredit({ month: '2026-09', dryRun: true });
    const credits = Object.fromEntries(preview.sample.map((row) => [row.name, row.credits]));
    // Joined 10 Sep: 21/30 of a day rounds to half a day of each type.
    expect(credits['JOIN Test']).toMatch(/0\.5/);
    // 59.5 PL + 1 would pass 60: only 0.5 PL is credited.
    expect(credits['FULL Test']).toMatch(/0\.5/);
  });
});
