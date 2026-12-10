import type { AuthUser } from '@gnomon/shared';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Site preferences JSON export / import, against MongoDB. Runs only with
 * GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated gnomon_import_changes_*test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function bulkUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_site_prefs_test`;
  return url.toString();
}

describe.skipIf(!baseUri)('site preferences JSON with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let User: typeof import('../src/modules/auth/user.model.js').User;
  let DepartmentApprovalPolicy: typeof import('../src/modules/policies/department-approval-policy.model.js').DepartmentApprovalPolicy;
  let prefs: typeof import('../src/modules/settings/site-preferences.service.js');

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ User } = await import('../src/modules/auth/user.model.js'));
    ({ DepartmentApprovalPolicy } =
      await import('../src/modules/policies/department-approval-policy.model.js'));
    prefs = await import('../src/modules/settings/site-preferences.service.js');
    await mongoose.connect(bulkUri(baseUri!));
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

  async function administrator(): Promise<AuthUser> {
    const employee = await person('ADMIN');
    const account = await User.create({
      employeeId: employee._id,
      email: 'admin@example.test',
      passwordHash: await bcrypt.hash('correct-horse-battery', 4),
      status: 'active',
    });
    return {
      id: String(account._id),
      employeeId: String(employee._id),
      employeeCode: 'ADMIN',
      displayName: 'Admin',
      email: 'admin@example.test',
      permissions: ['employee:update', 'employee:read'],
      scopes: [{ type: 'company', ids: [] }],
      grants: [
        {
          roleCode: 'SYSTEM_ADMIN',
          permissions: ['employee:update', 'employee:read'],
          scope: { type: 'company', ids: [] },
        },
      ],
    } as AuthUser;
  }

  it('exports without passwords, round-trips and applies only with the password', async () => {
    const admin = await administrator();
    const approver = await person('APR1', { profileSource: 'users_csv' });
    const other = await person('APR2', { profileSource: 'users_csv' });
    await DepartmentApprovalPolicy.create({
      departmentName: 'Lighting',
      approvalSteps: 1,
      approver1EmployeeId: approver._id,
      emailTriggers: [],
    });

    const file = await prefs.exportSitePreferences();
    expect(file.format).toBe('gnomon.site-preferences');
    expect(JSON.stringify(file)).not.toMatch(/password/i);
    expect(file.departmentApprovals).toEqual([
      {
        departmentName: 'Lighting',
        approvalSteps: 1,
        approver1EmployeeCode: 'APR1',
        approver2EmployeeCodes: [],
        emailTriggers: [],
      },
    ]);

    // The site's own export changes nothing.
    const all = ['shifts', 'tips', 'departmentApprovals'] as const;
    const same = await prefs.importSitePreferences(
      admin,
      { file, sections: [...all], dryRun: true },
      '10.0.0.1',
    );
    expect(same.sections.flatMap((section) => section.changes)).toEqual([]);

    const edited = {
      ...file,
      shifts: [
        ...file.shifts!,
        { name: 'Night', startTime: '22:00', endTime: '06:00', isDefault: false, active: true },
      ],
      tips: { enabled: false, intervalMinutes: 240, displaySeconds: 20 },
      departmentApprovals: [
        {
          departmentName: 'Lighting',
          approvalSteps: 2 as const,
          approver1EmployeeCode: 'APR1',
          approver2EmployeeCodes: ['APR2'],
          emailTriggers: ['hr@example.test'],
        },
        {
          departmentName: 'Nowhere',
          approvalSteps: 1 as const,
          approver1EmployeeCode: 'APR1',
          approver2EmployeeCodes: [],
          emailTriggers: [],
        },
      ],
    };
    const preview = await prefs.importSitePreferences(
      admin,
      { file: edited, sections: [...all], dryRun: true },
      '10.0.0.1',
    );
    const bySection = Object.fromEntries(preview.sections.map((s) => [s.section, s]));
    expect(bySection.shifts!.changes).toEqual(['Add shift Night (22:00–06:00)']);
    expect(bySection.tips!.changes).toHaveLength(1);
    expect(bySection.departmentApprovals!.changes).toHaveLength(1);
    expect(bySection.departmentApprovals!.warnings[0]).toMatch(/Nowhere: no such department/);
    // A preview saves nothing.
    expect(
      (await DepartmentApprovalPolicy.findOne({ departmentName: 'Lighting' }).lean())
        ?.approvalSteps,
    ).toBe(1);

    await expect(
      prefs.importSitePreferences(
        admin,
        { file: edited, sections: [...all], dryRun: false, password: 'wrong' },
        '10.0.0.1',
      ),
    ).rejects.toThrow(/password is not correct/);

    await prefs.importSitePreferences(
      admin,
      { file: edited, sections: [...all], dryRun: false, password: 'correct-horse-battery' },
      '10.0.0.1',
    );
    const policy = await DepartmentApprovalPolicy.findOne({ departmentName: 'Lighting' }).lean();
    expect(policy?.approvalSteps).toBe(2);
    expect(policy?.approver2EmployeeIds.map(String)).toEqual([String(other._id)]);
    expect(policy?.emailTriggers).toEqual(['hr@example.test']);
    const after = await prefs.exportSitePreferences();
    expect(after.tips).toEqual({ enabled: false, intervalMinutes: 240, displaySeconds: 20 });
    expect(after.shifts!.map((shift) => shift.name)).toContain('Night');
  });

  it('keeps email off when the file turns it on but no SMTP password is saved', async () => {
    const admin = await administrator();
    const result = await prefs.importSitePreferences(
      admin,
      {
        file: {
          format: 'gnomon.site-preferences',
          version: 1,
          smtp: {
            enabled: true,
            host: 'smtp.example.test',
            port: 587,
            security: 'starttls',
            username: 'mailer',
            allowSelfSignedCertificate: false,
            fromName: 'Gnomon',
            fromAddress: 'gnomon@example.test',
            replyTo: null,
          },
        },
        sections: ['smtp'],
        dryRun: false,
        password: 'correct-horse-battery',
      },
      '10.0.0.1',
    );
    expect(result.sections[0]!.warnings[0]).toMatch(/left off/);
    expect((await prefs.exportSitePreferences()).smtp).toMatchObject({
      enabled: false,
      host: 'smtp.example.test',
    });
  });
});
