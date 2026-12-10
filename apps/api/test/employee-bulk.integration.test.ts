import type { AuthUser } from '@gnomon/shared';
import bcrypt from 'bcryptjs';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Bulk delete / deactivate on the People page, against MongoDB. Runs only with
 * GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated gnomon_import_changes_*test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function bulkUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_people_bulk_test`;
  return url.toString();
}

describe.skipIf(!baseUri)('bulk people actions with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let User: typeof import('../src/modules/auth/user.model.js').User;
  let LeaveRequest: typeof import('../src/modules/leaves/leave.model.js').LeaveRequest;
  let LdapSettings: typeof import('../src/modules/settings/ldap-settings.model.js').LdapSettings;
  let bulkEmployeeAction: typeof import('../src/modules/employees/employee-bulk.service.js').bulkEmployeeAction;

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ User } = await import('../src/modules/auth/user.model.js'));
    ({ LeaveRequest } = await import('../src/modules/leaves/leave.model.js'));
    ({ LdapSettings } = await import('../src/modules/settings/ldap-settings.model.js'));
    ({ bulkEmployeeAction } = await import('../src/modules/employees/employee-bulk.service.js'));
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

  it('changes nobody when the password is wrong', async () => {
    const admin = await administrator();
    const temp = await person('TEMP1');
    await expect(
      bulkEmployeeAction(
        admin,
        { action: 'delete', employeeIds: [String(temp._id)], password: 'wrong' },
        '10.0.0.1',
      ),
    ).rejects.toThrow(/password is not correct/);
    expect(await Employee.exists({ _id: temp._id })).toBeTruthy();
  });

  it('deletes the selected people, keeps those with history and never the admin', async () => {
    const admin = await administrator();
    const temps = await Promise.all(['TEMP1', 'TEMP2', 'TEMP3'].map((code) => person(code)));
    const withLeave = await person('KEEP1');
    await LeaveRequest.create({
      employeeId: withLeave._id,
      managerEmployeeId: new Types.ObjectId(),
      leaveType: 'casual',
      startDate: '2026-12-01',
      endDate: '2026-12-01',
      dayPart: 'full_day',
      requestedDays: 1,
      workingDates: ['2026-12-01'],
      reservedDates: ['2026-12-01'],
      reason: 'Personal work',
      status: 'approved',
    });

    const result = await bulkEmployeeAction(
      admin,
      {
        action: 'delete',
        employeeIds: [...temps, withLeave]
          .map((employee) => String(employee._id))
          .concat(admin.employeeId),
        password: 'correct-horse-battery',
      },
      '10.0.0.1',
    );
    expect(result.done.map((employee) => employee.employeeCode).sort()).toEqual([
      'TEMP1',
      'TEMP2',
      'TEMP3',
    ]);
    expect(result.failed.find((employee) => employee.employeeCode === 'KEEP1')).toMatchObject({
      canDeactivate: true,
    });
    expect(result.failed.find((employee) => employee.employeeCode === 'ADMIN')).toMatchObject({
      canDeactivate: false,
    });
    expect(await Employee.countDocuments({ employeeCode: /^TEMP/ })).toBe(0);
    expect(await Employee.exists({ _id: withLeave._id })).toBeTruthy();
    expect(await Employee.exists({ _id: admin.employeeId })).toBeTruthy();

    // The ones with history can be set Inactive instead.
    const deactivated = await bulkEmployeeAction(
      admin,
      {
        action: 'deactivate',
        employeeIds: [String(withLeave._id)],
        password: 'correct-horse-battery',
      },
      '10.0.0.1',
    );
    expect(deactivated.done).toHaveLength(1);
    expect((await Employee.findById(withLeave._id).lean())?.status).toBe('inactive');
  });

  it('keeps deleted directory people out of the nightly sync', async () => {
    const admin = await administrator();
    await LdapSettings.create({
      key: 'ldap',
      sync: { enabled: true, excluded: ['OU=service-accounts'] },
    }).catch(async () => {
      // Required connection fields differ by version; store the sync part directly.
      await LdapSettings.collection.insertOne({
        key: 'ldap',
        sync: { enabled: true, excluded: ['OU=service-accounts'] },
      });
    });
    const temp = await person('LDAPTEMP', {
      profileSource: 'ldap',
      email: 'temp.render@example.test',
    });
    const result = await bulkEmployeeAction(
      admin,
      { action: 'delete', employeeIds: [String(temp._id)], password: 'correct-horse-battery' },
      '10.0.0.1',
    );
    expect(result.done).toHaveLength(1);
    expect(result.syncExclusionsAdded).toBe(1);
    const settings = await LdapSettings.collection.findOne({ key: 'ldap' });
    expect(settings?.sync.excluded).toEqual(['OU=service-accounts', 'temp.render']);
  });
});
