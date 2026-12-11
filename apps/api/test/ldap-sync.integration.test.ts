import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Directory sync against MongoDB with a fake directory. Runs with the same
 * opt-in variable as the other integration suites, on `<db>_ldapsync_test`.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

type Person = {
  dn: string;
  username: string;
  email: string | null;
  firstName: string;
  lastName: string;
  displayName: string | null;
  department: string | null;
  designation: string | null;
  employeeId: string | null;
  disabled: boolean;
};
const directory: { people: Person[] } = { people: [] };
const mailbox: { to: string[]; subject: string; text: string }[] = [];
const ldapSettings = { notifyAdmins: false };

vi.mock('../src/modules/settings/smtp.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/modules/settings/smtp.service.js')>();
  return {
    ...original,
    sendMail: async (mail: { to: string | string[]; subject: string; text: string }) => {
      mailbox.push({
        to: Array.isArray(mail.to) ? mail.to : [mail.to],
        subject: mail.subject,
        text: mail.text,
      });
      return { sent: true as const, messageId: 'test' };
    },
  };
});

vi.mock('../src/modules/settings/ldap.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/modules/settings/ldap.service.js')>();
  return {
    ...original,
    storedLdapSettings: async () => ({
      key: 'ldap',
      enabled: true,
      autoCreateUsers: true,
      notifyAdmins: ldapSettings.notifyAdmins,
    }),
    listDirectoryPeople: async () => directory.people,
    saveLdapSyncResult: async () => undefined,
  };
});

function syncUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_ldapsync_test`;
  return url.toString();
}

const person = (username: string, overrides: Partial<Person> = {}): Person => ({
  dn: `CN=${username},OU=users,DC=example,DC=test`,
  username,
  email: `${username}@example.test`,
  firstName: username,
  lastName: 'Directory',
  displayName: `${username} Directory`,
  department: 'Compositing',
  designation: 'Artist',
  employeeId: null,
  disabled: false,
  ...overrides,
});

describe.skipIf(!baseUri)('directory sync with MongoDB', () => {
  let syncDirectory: typeof import('../src/modules/auth/ldap-accounts.service.js').syncDirectory;
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let User: typeof import('../src/modules/auth/user.model.js').User;

  beforeAll(async () => {
    ({ syncDirectory } = await import('../src/modules/auth/ldap-accounts.service.js'));
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ User } = await import('../src/modules/auth/user.model.js'));
    await mongoose.connect(syncUri(baseUri!));
    await mongoose.connection.dropDatabase();
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
    mailbox.length = 0;
    ldapSettings.notifyAdmins = false;
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('adds new people with a login, links existing ones and disables removed accounts', async () => {
    // An existing directory person from the users CSV, without a login yet.
    await Employee.create({
      employeeCode: 'DDIH100',
      firstName: 'Existing',
      lastName: 'Person',
      email: 'existing@example.test',
      timezone: 'Asia/Kolkata',
      profileSource: 'users_csv',
      status: 'active',
    });
    // The built-in local administrator must never be touched.
    const admin = await Employee.create({
      employeeCode: 'ADMIN',
      firstName: 'Local',
      lastName: 'Admin',
      email: 'admin@example.test',
      timezone: 'Asia/Kolkata',
      profileSource: 'system',
      status: 'active',
    });
    await User.create({
      employeeId: admin._id,
      email: 'admin@example.test',
      passwordHash: 'x',
      authSource: 'local',
    });
    directory.people = [
      person('newbie', { employeeId: 'DDIH200' }),
      person('existing', { email: 'existing@example.test' }),
      person('gone', { disabled: true }),
    ];

    const preview = await syncDirectory({ dryRun: true });
    expect(preview).toMatchObject({ ok: true, directoryUsers: 3, created: 1, linked: 1 });
    expect(await User.countDocuments()).toBe(1);

    const applied = await syncDirectory({ dryRun: false });
    expect(applied).toMatchObject({ created: 1, linked: 1, deactivated: 0 });
    const newbie = await Employee.findOne({ email: 'newbie@example.test' }).lean();
    expect(newbie).toMatchObject({
      employeeCode: 'DDIH200',
      profileSource: 'ldap',
      status: 'active',
    });
    expect(await User.findOne({ employeeId: newbie!._id }).lean()).toMatchObject({
      authSource: 'ldap',
      status: 'active',
    });
    expect(await User.countDocuments({ authSource: 'ldap' })).toBe(2);

    // A second run changes nothing.
    expect(await syncDirectory({ dryRun: false })).toMatchObject({
      created: 0,
      linked: 0,
      deactivated: 0,
    });

    // Disabled in the directory -> disabled in Gnomon; back -> re-enabled.
    directory.people = [
      person('newbie', { employeeId: 'DDIH200', disabled: true }),
      person('existing', { email: 'existing@example.test' }),
    ];
    expect(await syncDirectory({ dryRun: false })).toMatchObject({ deactivated: 1 });
    expect((await Employee.findById(newbie!._id).lean())?.status).toBe('inactive');
    expect((await User.findOne({ employeeId: newbie!._id }).lean())?.status).toBe('inactive');
    expect((await User.findOne({ employeeId: admin._id }).lean())?.status).toBe('active');

    directory.people = [
      person('newbie', { employeeId: 'DDIH200' }),
      person('existing', { email: 'existing@example.test' }),
    ];
    expect(await syncDirectory({ dryRun: false })).toMatchObject({ reactivated: 1 });
    expect((await Employee.findById(newbie!._id).lean())?.status).toBe('active');
  });

  it('gives directory people a login ID even without a department, and fills it in later', async () => {
    directory.people = [
      person('nodept', { employeeId: 'DDIH300', department: null, designation: null }),
    ];
    await syncDirectory({ dryRun: false });
    const created = await Employee.findOne({ email: 'nodept@example.test' }).lean();
    expect(created?.hrProfile).toMatchObject({
      userId: 'nodept',
      mailId: 'nodept@example.test',
      fullName: 'nodept Directory',
      departmentName: '',
    });

    // Someone created before this fix, with no HR profile at all.
    await Employee.updateOne({ _id: created!._id }, { $set: { hrProfile: null } });
    directory.people = [
      person('nodept', { employeeId: 'DDIH300', department: 'Lighting', designation: 'Artist' }),
    ];
    expect(await syncDirectory({ dryRun: false })).toMatchObject({ updated: 1 });
    expect((await Employee.findById(created!._id).lean())?.hrProfile).toMatchObject({
      userId: 'nodept',
      departmentName: 'Lighting',
      designation: 'Artist',
    });
  });

  it('adds only people with an Emp ID, never changes existing details, and gives everyone the Employee role', async () => {
    const { RoleAssignment, Role } = await import('../src/modules/roles/role.model.js');
    // From the users CSV, with an account made earlier that has no role.
    const csvPerson = await Employee.create({
      employeeCode: 'DDIC010',
      firstName: 'Csv',
      lastName: 'Person',
      email: 'csv@example.test',
      timezone: 'Asia/Kolkata',
      profileSource: 'users_csv',
      hrProfile: {
        source: 'users_csv',
        userId: 'csv',
        mailId: 'csv@example.test',
        fullName: 'Csv Person',
        designation: 'Lead',
        departmentName: 'Paint',
        emailTriggers: [],
        importedAt: new Date(),
      },
      status: 'active',
    });
    const csvAccount = await User.create({
      employeeId: csvPerson._id,
      email: 'csv@example.test',
      passwordHash: 'x',
      authSource: 'local',
    });
    directory.people = [
      person('csv', {
        email: 'csv@example.test',
        firstName: 'Other',
        displayName: 'Other Name',
        department: 'Roto',
        designation: 'Artist',
      }),
      person('noid'),
      person('location', { employeeId: 'Chennai Office' }),
      person('withid', { employeeId: ' ddii0042 ' }),
    ];

    const preview = await syncDirectory({ dryRun: true });
    expect(preview).toMatchObject({ created: 1, linked: 1 });
    expect(preview.samples.created.map((item) => item.username)).toEqual(['withid']);
    expect(preview.skipped.map((item) => item.name).sort()).toEqual([
      'location Directory',
      'noid Directory',
    ]);
    expect(preview.message).toContain('2 not added (no Emp ID in the directory)');

    await syncDirectory({ dryRun: false });
    expect(await Employee.exists({ email: 'noid@example.test' })).toBeNull();
    expect(await Employee.exists({ email: 'location@example.test' })).toBeNull();
    expect((await Employee.findOne({ email: 'withid@example.test' }).lean())?.employeeCode).toBe(
      'DDII0042',
    );
    const after = await Employee.findById(csvPerson._id).lean();
    expect(after).toMatchObject({ firstName: 'Csv', employeeCode: 'DDIC010' });
    expect(after?.hrProfile).toMatchObject({
      fullName: 'Csv Person',
      departmentName: 'Paint',
      designation: 'Lead',
    });

    const employeeRole = await Role.findOne({ code: 'EMPLOYEE' }).lean();
    const holders = await RoleAssignment.find({ roleId: employeeRole!._id }).lean();
    const withRole = new Set(holders.map((assignment) => String(assignment.userId)));
    const accounts = await User.find().lean();
    expect(accounts).toHaveLength(2);
    expect(accounts.every((account) => withRole.has(String(account._id)))).toBe(true);
    expect(withRole.has(String(csvAccount._id))).toBe(true);
  });

  it('refuses to disable many accounts at once or to act on an empty directory', async () => {
    directory.people = Array.from({ length: 12 }, (_, index) =>
      person(`user${index}`, { employeeId: `DDIH${400 + index}` }),
    );
    expect(await syncDirectory({ dryRun: false })).toMatchObject({ created: 12 });

    directory.people = [];
    const empty = await syncDirectory({ dryRun: false });
    expect(empty).toMatchObject({ ok: false, deactivated: 0 });

    // 6 of 12 would be disabled: more than the safety limit, so nobody is.
    directory.people = directory.people.concat(
      Array.from({ length: 6 }, (_, index) =>
        person(`user${index}`, { employeeId: `DDIH${400 + index}` }),
      ),
    );
    const held = await syncDirectory({ dryRun: false });
    expect(held).toMatchObject({ ok: true, deactivated: 0, heldBack: 6 });
    expect(await User.countDocuments({ status: 'active' })).toBe(12);
  });

  it('adds new directory people without counting attendance, tells admins, and stops LOP on disable', async () => {
    const { ensureSystemRoles } = await import('../src/modules/roles/system-roles.js');
    const { RoleAssignment } = await import('../src/modules/roles/role.model.js');
    const { Notification } = await import('../src/modules/notifications/notification.model.js');
    const { DailyTimecard } = await import('../src/modules/reconciliation/daily-timecard.model.js');
    const { ensureDailyAttendanceRecords } =
      await import('../src/modules/reconciliation/daily-attendance.job.js');
    const { getWorkDate } = await import('@gnomon/shared');
    const roles = await ensureSystemRoles();
    const admin = await Employee.create({
      employeeCode: 'ADM1',
      firstName: 'Admin',
      lastName: 'One',
      email: 'admin1@example.test',
      timezone: 'Asia/Kolkata',
      profileSource: 'users_csv',
      status: 'active',
    });
    const adminAccount = await User.create({
      employeeId: admin._id,
      email: 'admin1@example.test',
      passwordHash: 'x',
      authSource: 'local',
    });
    await RoleAssignment.create({
      userId: adminAccount._id,
      roleId: roles.get('SYSTEM_ADMIN')!._id,
      scopeType: 'company',
    });
    ldapSettings.notifyAdmins = true;
    directory.people = [person('fresh', { employeeId: 'DDIH700' })];

    await syncDirectory({ dryRun: false });
    const fresh = await Employee.findOne({ email: 'fresh@example.test' }).lean();
    expect(fresh?.attendanceCounting).toMatchObject({ counted: false, from: null });
    const notices = await Notification.find({ recipientEmployeeId: admin._id }).lean();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: 'user_provisioned',
      title: '1 new person from Active Directory',
      href: '/people?attendance=not_counted&status=active',
    });
    expect(notices[0]!.message).toContain('fresh Directory');
    expect(mailbox).toHaveLength(1);
    expect(mailbox[0]).toMatchObject({
      to: ['admin1@example.test'],
      subject: 'Gnomon: 1 new person from Active Directory',
    });
    expect(mailbox[0]!.text).toContain('Attendance (LOP) is not counted');

    // Not counted: the daily job gives them no LOP row (the users.csv admin gets one).
    const now = new Date('2026-12-09T05:00:00Z'); // Wednesday 10:30 IST
    const today = getWorkDate(now);
    await Employee.collection.updateMany(
      {},
      { $set: { createdAt: new Date('2026-12-01T00:00:00Z') } },
    );
    await ensureDailyAttendanceRecords(today, now);
    expect(await DailyTimecard.exists({ employeeId: fresh!._id })).toBeNull();
    expect(await DailyTimecard.exists({ employeeId: admin._id, workDate: today })).not.toBeNull();

    // Counted, then disabled in the directory: inactive from today, today's LOP removed.
    await Employee.updateOne(
      { _id: fresh!._id },
      { $set: { attendanceCounting: { counted: true, from: today } } },
    );
    await ensureDailyAttendanceRecords(today, now);
    expect(await DailyTimecard.exists({ employeeId: fresh!._id, workDate: today })).not.toBeNull();
    directory.people = [person('fresh', { employeeId: 'DDIH700', disabled: true })];
    await syncDirectory({ dryRun: false });
    const gone = await Employee.findById(fresh!._id).lean();
    expect(gone).toMatchObject({ status: 'inactive', deactivatedOn: getWorkDate(new Date()) });
    expect(
      await DailyTimecard.exists({
        employeeId: fresh!._id,
        workDate: { $gte: gone!.deactivatedOn! },
      }),
    ).toBeNull();
    const disabledNotice = await Notification.findOne({ kind: 'directory_sync' }).lean();
    expect(disabledNotice?.title).toBe('1 person deactivated (disabled in Active Directory)');
    expect(mailbox).toHaveLength(2);
  });

  it('tells admins when the directory cannot be read', async () => {
    const { ensureSystemRoles } = await import('../src/modules/roles/system-roles.js');
    const { RoleAssignment } = await import('../src/modules/roles/role.model.js');
    const { Notification } = await import('../src/modules/notifications/notification.model.js');
    const roles = await ensureSystemRoles();
    const admin = await Employee.create({
      employeeCode: 'ADM2',
      firstName: 'Admin',
      lastName: 'Two',
      email: 'admin2@example.test',
      timezone: 'Asia/Kolkata',
      profileSource: 'users_csv',
      status: 'active',
    });
    const account = await User.create({
      employeeId: admin._id,
      email: 'admin2@example.test',
      passwordHash: 'x',
      authSource: 'local',
    });
    await RoleAssignment.create({
      userId: account._id,
      roleId: roles.get('SYSTEM_ADMIN')!._id,
      scopeType: 'company',
    });
    directory.people = [];
    await syncDirectory({ dryRun: false });
    const notice = await Notification.findOne({ recipientEmployeeId: admin._id }).lean();
    expect(notice).toMatchObject({ kind: 'directory_sync', title: 'Directory sync failed' });
    // Email is off in this run.
    expect(mailbox).toHaveLength(0);
  });
});
