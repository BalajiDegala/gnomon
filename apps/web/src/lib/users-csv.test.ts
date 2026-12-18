import { describe, expect, it } from 'vitest';

import { parseCsv, previewUsersCsv, USERS_CSV_COLUMNS } from './users-csv';

const header = USERS_CSV_COLUMNS.join(',');

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, CRLF, a BOM and blank lines', () => {
    expect(parseCsv('﻿a,"b, c","say ""hi"""\r\n\r\n1,2,3\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
  });
});

describe('previewUsersCsv', () => {
  it('reads rows and flags problems before validating', () => {
    const preview = previewUsersCsv(
      [
        header,
        'ddic1,Asha,asha@example.com,Asha  Kumar,Artist,Roto,NA,,',
        'DDIC1,bad id!,nope,,,,,,',
      ].join('\n'),
    );
    expect(preview.missingColumns).toEqual([]);
    expect(preview.rows[0]).toMatchObject({
      rowNumber: 2,
      employeeId: 'DDIC1',
      userId: 'asha',
      fullName: 'Asha Kumar',
      leaveApprover1: '',
      problems: [],
    });
    expect(preview.rows[1]!.problems).toEqual([
      'User ID is invalid',
      'Mail ID is invalid',
      'Emp name is required',
      'New Designation is required',
      'Dept is required',
      'Emp ID is duplicated',
    ]);
  });

  it('lists missing columns', () => {
    expect(previewUsersCsv('Emp ID,User ID\nA1,a1').missingColumns).toHaveLength(7);
  });
});
