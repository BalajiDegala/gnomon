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

vi.mock('../src/modules/settings/ldap.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/modules/settings/ldap.service.js')>();
  return {
    ...original,
    storedLdapSettings: async () => ({ key: 'ldap', enabled: true, autoCreateUsers: true }),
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
      person('newbie'),
      person('existing', { email: 'existing@example.test' }),
      person('gone', { disabled: true }),
    ];

    const preview = await syncDirectory({ dryRun: true });
    expect(preview).toMatchObject({ ok: true, directoryUsers: 3, created: 1, linked: 1 });
    expect(await User.countDocuments()).toBe(1);

    const applied = await syncDirectory({ dryRun: false });
    expect(applied).toMatchObject({ created: 1, linked: 1, deactivated: 0 });
    const newbie = await Employee.findOne({ email: 'newbie@example.test' }).lean();
    expect(newbie).toMatchObject({ profileSource: 'ldap', status: 'active' });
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
      person('newbie', { disabled: true }),
      person('existing', { email: 'existing@example.test' }),
    ];
    expect(await syncDirectory({ dryRun: false })).toMatchObject({ deactivated: 1 });
    expect((await Employee.findById(newbie!._id).lean())?.status).toBe('inactive');
    expect((await User.findOne({ employeeId: newbie!._id }).lean())?.status).toBe('inactive');
    expect((await User.findOne({ employeeId: admin._id }).lean())?.status).toBe('active');

    directory.people = [person('newbie'), person('existing', { email: 'existing@example.test' })];
    expect(await syncDirectory({ dryRun: false })).toMatchObject({ reactivated: 1 });
    expect((await Employee.findById(newbie!._id).lean())?.status).toBe('active');
  });

  it('refuses to disable many accounts at once or to act on an empty directory', async () => {
    directory.people = Array.from({ length: 12 }, (_, index) => person(`user${index}`));
    expect(await syncDirectory({ dryRun: false })).toMatchObject({ created: 12 });

    directory.people = [];
    const empty = await syncDirectory({ dryRun: false });
    expect(empty).toMatchObject({ ok: false, deactivated: 0 });

    // 6 of 12 would be disabled: more than the safety limit, so nobody is.
    directory.people = directory.people.concat(
      Array.from({ length: 6 }, (_, index) => person(`user${index}`)),
    );
    const held = await syncDirectory({ dryRun: false });
    expect(held).toMatchObject({ ok: true, deactivated: 0, heldBack: 6 });
    expect(await User.countDocuments({ status: 'active' })).toBe(12);
  });
});
