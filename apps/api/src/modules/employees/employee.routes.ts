import {
  BulkEmployeeActionRequestSchema,
  CreateEmployeeRequestSchema,
  EmployeeDirectoryQuerySchema,
  UpdateApproversRequestSchema,
  UpdateEmployeeRequestSchema,
} from '@gnomon/shared';
import { Router } from 'express';
import { z } from 'zod';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { updateApprovers } from './approvers.service.js';
import { HttpError } from '../../middleware/errors.js';
import {
  createEmployee,
  deleteEmployee,
  listEmployees,
  updateEmployee,
} from './employee.service.js';
import { bulkEmployeeAction } from './employee-bulk.service.js';
import { listDepartmentNames } from '../policies/approval-policy.service.js';

const EmployeeParamsSchema = z.object({
  employeeId: z.string().regex(/^[a-f\d]{24}$/i),
});

export const employeeRouter = Router();
employeeRouter.use(requireAuth);

employeeRouter.get('/', requirePermission('employee:read'), async (request, response) => {
  const input = EmployeeDirectoryQuerySchema.parse(request.query);
  response.json({ directory: await listEmployees(request.authUser!, input) });
});

/** Department names a person can be placed in (Departments & approvers). */
employeeRouter.get(
  '/departments',
  requirePermission('employee:read'),
  async (_request, response) => {
    response.json({ departments: await listDepartmentNames() });
  },
);

employeeRouter.post('/', requirePermission('employee:update'), async (request, response) => {
  const input = CreateEmployeeRequestSchema.parse(request.body);
  response.status(201).json({ employee: await createEmployee(request.authUser!, input) });
});

/** Delete or deactivate many people at once; requires the administrator's password. */
employeeRouter.post('/bulk', requirePermission('employee:update'), async (request, response) => {
  const input = BulkEmployeeActionRequestSchema.parse(request.body);
  if (input.action === 'delete' && !request.authUser!.permissions.includes('employee:delete')) {
    throw new HttpError(403, 'You do not have permission to delete people', 'FORBIDDEN');
  }
  response.json({
    result: await bulkEmployeeAction(request.authUser!, input, request.ip ?? null),
  });
});

/** Approver 1/2 for many people: set by hand, back to the department, keep / stop keeping. */
employeeRouter.post(
  '/approvers',
  requirePermission('approvers:manage'),
  async (request, response) => {
    const input = UpdateApproversRequestSchema.parse(request.body);
    response.json({ result: await updateApprovers(request.authUser!, input) });
  },
);

employeeRouter.patch(
  '/:employeeId',
  requirePermission('employee:update'),
  async (request, response) => {
    const { employeeId } = EmployeeParamsSchema.parse(request.params);
    const input = UpdateEmployeeRequestSchema.parse(request.body);
    response.json({ employee: await updateEmployee(request.authUser!, employeeId, input) });
  },
);

employeeRouter.delete(
  '/:employeeId',
  requirePermission('employee:delete'),
  async (request, response) => {
    const { employeeId } = EmployeeParamsSchema.parse(request.params);
    await deleteEmployee(request.authUser!, employeeId);
    response.status(204).end();
  },
);
