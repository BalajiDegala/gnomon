import { getWorkDate } from '@gnomon/shared';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * users.csv validation (dry run) and the "count from" date for new people.
 * Runs only with GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated *_test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function previewUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_users_preview_test`;
  return url.toString();
}

const header =
  'Emp ID,User ID,Mail ID,Emp name,New Designation,Dept,Leave Approver 1,Leave Approver 2,Email Triggers';
function csv(rows: Array<[code: string, name: string, designation?: string, approver1?: string]>) {
  return [
    header,
    ...rows.map(
      ([code, name, designation = 'Artist', approver1 = '']) =>
        `${code},${code.toLowerCase()},${code.toLowerCase()}@example.invalid,${name},${designation},Roto,${approver1},,`,
    ),
  ].join('\n');
}

function daysAgo(days: number): string {
  const value = new Date(`${getWorkDate(new Date())}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - days);
  return value.toISOString().slice(0, 10);
}

describe.skipIf(!baseUri)('users.csv validation with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let DailyTimecard: typeof import('../src/modules/reconciliation/daily-timecard.model.js').DailyTimecard;
  let service: typeof import('../src/modules/imports/user-directory-import.service.js');
  const importedBy = String(new Types.ObjectId());

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ DailyTimecard } = await import('../src/modules/reconciliation/daily-timecard.model.js'));
    service = await import('../src/modules/imports/user-directory-import.service.js');
    await mongoose.connect(previewUri(baseUri!));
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

  it('shows new, changed, unchanged and missing people without changing anything', async () => {
    await service.importUserDirectoryCsv({
      fileName: 'users.csv',
      csvText: csv([
        ['PV001', 'Asha Kumar'],
        ['PV002', 'Bala Raman'],
        ['PV003', 'Chitra Devi'],
      ]),
      importedBy,
    });
    await Employee.updateOne({ employeeCode: 'PV002' }, { status: 'inactive' }).exec();
    const before = await Employee.countDocuments().exec();
    const countFrom = daysAgo(5);

    const preview = await service.previewUserDirectoryCsv({
      fileName: 'users.csv',
      csvText: [
        csv([
          ['PV001', 'Asha Kumar'],
          ['PV002', 'Bala Raman', 'Lead Artist'],
          ['PV010', 'Deepa Nair', 'Artist', 'Asha Kumar'],
          ['PV011', 'Esha Iyer', 'Artist', 'Nobody Here'],
        ]),
        'BAD ID!,x,not-an-email,,,,,,',
      ].join('\n'),
      countFrom,
    });

    expect(await Employee.countDocuments().exec()).toBe(before);
    expect(preview.summary).toEqual({
      newPeople: 2,
      updated: 1,
      unchanged: 1,
      reactivated: 1,
      errors: 1,
      notInFile: 1,
    });
    const byCode = new Map(preview.rows.map((row) => [row.employeeId, row]));
    expect(byCode.get('PV001')).toMatchObject({ action: 'unchanged', matchedBy: 'employee_id' });
    expect(byCode.get('PV001')!.existing).toMatchObject({
      addedOn: getWorkDate(new Date()),
      lastImportedOn: getWorkDate(new Date()),
      counted: true,
    });
    expect(byCode.get('PV002')).toMatchObject({ action: 'update', reactivates: true });
    expect(byCode.get('PV002')!.changes.map((change) => change.field)).toEqual([
      'designation',
      'status',
    ]);
    expect(byCode.get('PV010')).toMatchObject({
      action: 'new',
      existing: null,
      countFrom,
      warnings: [],
    });
    expect(byCode.get('PV011')!.warnings).toEqual(['Approver "Nobody Here" is not in this file']);
    expect(preview.unresolvedApproverNames).toEqual(['Nobody Here']);
    expect(preview.notInFile.map((person) => person.employeeCode)).toEqual(['PV003']);
    expect(preview.errors[0]).toMatchObject({ rowNumber: 6 });
  });

  it('counts new people from the chosen day and fills their missed days', async () => {
    const countFrom = daysAgo(6);
    const result = await service.importUserDirectoryCsv({
      fileName: 'users.csv',
      csvText: csv([['PV020', 'Farah Khan']]),
      importedBy,
      countFrom,
    });

    expect(result).toMatchObject({ createdEmployees: 1, countFrom });
    const person = await Employee.findOne({ employeeCode: 'PV020' }).orFail().lean().exec();
    expect(person.attendanceCounting).toMatchObject({ counted: true, from: countFrom });
    const rows = await DailyTimecard.find({ employeeId: person._id }).lean().exec();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.workDate >= countFrom)).toBe(true);
  });
});
