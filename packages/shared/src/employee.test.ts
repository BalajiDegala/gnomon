import { describe, expect, it } from 'vitest';

import {
  BulkEmployeeActionRequestSchema,
  CreateEmployeeRequestSchema,
  UpdateEmployeeRequestSchema,
} from './employee.js';
import { CreateDepartmentRequestSchema } from './policy.js';

describe('employee contracts', () => {
  it('normalizes employee identifiers and email addresses', () => {
    const result = CreateEmployeeRequestSchema.parse({
      employeeCode: ' ddi-102 ',
      firstName: ' Asha ',
      lastName: ' Rao ',
      email: ' ASHA.RAO@EXAMPLE.TEST ',
    });

    expect(result).toMatchObject({
      employeeCode: 'DDI-102',
      firstName: 'Asha',
      lastName: 'Rao',
      email: 'asha.rao@example.test',
      timezone: 'Asia/Kolkata',
    });
  });

  it('requires at least one field in an employee update', () => {
    expect(UpdateEmployeeRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateEmployeeRequestSchema.safeParse({ status: 'inactive' }).success).toBe(true);
  });

  it('adds people without counting attendance (LOP) unless asked', () => {
    const base = { employeeCode: 'E1', firstName: 'A', lastName: 'B', email: 'a@example.test' };
    expect(CreateEmployeeRequestSchema.parse(base).countsAttendance).toBe(false);
    expect(
      CreateEmployeeRequestSchema.parse({ ...base, countsAttendance: true }).countsAttendance,
    ).toBe(true);
  });

  it('asks for a password only for delete and deactivate, and a location for set_location', () => {
    const ids = ['507f1f77bcf86cd799439011'];
    expect(
      BulkEmployeeActionRequestSchema.safeParse({ action: 'deactivate', employeeIds: ids }).success,
    ).toBe(false);
    expect(
      BulkEmployeeActionRequestSchema.safeParse({ action: 'activate', employeeIds: ids }).success,
    ).toBe(true);
    expect(
      BulkEmployeeActionRequestSchema.safeParse({ action: 'set_location', employeeIds: ids })
        .success,
    ).toBe(false);
    expect(
      BulkEmployeeActionRequestSchema.safeParse({
        action: 'set_location',
        employeeIds: ids,
        locationId: null,
      }).success,
    ).toBe(true);
  });

  it('accepts a new department with or without approvers', () => {
    expect(CreateDepartmentRequestSchema.parse({ departmentName: ' Paint ' })).toMatchObject({
      departmentName: 'Paint',
      approvalSteps: 1,
      approver1EmployeeId: null,
    });
    expect(
      CreateDepartmentRequestSchema.safeParse({ departmentName: 'Paint', approvalSteps: 2 })
        .success,
    ).toBe(false);
  });
});
