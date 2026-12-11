import type {
  BulkEmployeeActionRequest,
  BulkEmployeeActionResult,
  CreateEmployeeRequest,
  DepartmentNamesDto,
  EmployeeDirectoryDto,
  EmployeeDirectoryItemDto,
  UpdateApproversRequest,
  UpdateApproversResult,
  UpdateEmployeeRequest,
} from '@gnomon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from './auth';

interface DirectoryResponse {
  directory: EmployeeDirectoryDto;
}

interface EmployeeResponse {
  employee: EmployeeDirectoryItemDto;
}

export function useEmployeeDirectory() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canRead = user?.permissions.includes('employee:read') ?? false;
  const query = useQuery({
    queryKey: ['employees', 'directory'],
    queryFn: () => request<DirectoryResponse>('/api/v1/employees'),
    enabled: canRead,
  });
  const create = useMutation({
    mutationFn: (input: CreateEmployeeRequest) =>
      request<EmployeeResponse>('/api/v1/employees', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['employees', 'directory'] }),
  });
  const update = useMutation({
    mutationFn: ({ employeeId, input }: { employeeId: string; input: UpdateEmployeeRequest }) =>
      request<EmployeeResponse>(`/api/v1/employees/${employeeId}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['employees', 'directory'] }),
        queryClient.invalidateQueries({ queryKey: ['administration', 'locations'] }),
        queryClient.invalidateQueries({ queryKey: ['attendance-details'] }),
      ]),
  });

  const remove = useMutation({
    mutationFn: (employeeId: string) =>
      request<void>(`/api/v1/employees/${employeeId}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['employees'] }),
  });

  const bulk = useMutation({
    mutationFn: (input: BulkEmployeeActionRequest) =>
      request<{ result: BulkEmployeeActionResult }>('/api/v1/employees/bulk', {
        method: 'POST',
        body: JSON.stringify(input),
      }).then((response) => response.result),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['employees'] }),
        queryClient.invalidateQueries({ queryKey: ['administration', 'ldap'] }),
        queryClient.invalidateQueries({ queryKey: ['administration', 'locations'] }),
        queryClient.invalidateQueries({ queryKey: ['attendance-details'] }),
      ]),
  });

  const approvers = useMutation({
    mutationFn: (input: UpdateApproversRequest) =>
      request<{ result: UpdateApproversResult }>('/api/v1/employees/approvers', {
        method: 'POST',
        body: JSON.stringify(input),
      }).then((response) => response.result),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['employees'] }),
  });

  return {
    canRead,
    canManageApprovers: query.data?.directory.canManageApprovers ?? false,
    /** Set approvers by hand, back to the department, or keep / stop keeping. */
    updateApprovers: approvers.mutateAsync,
    isApproversUpdating: approvers.isPending,
    canCreate: query.data?.directory.canCreate ?? false,
    canUpdate: query.data?.directory.canUpdate ?? false,
    employees: query.data?.directory.employees ?? [],
    isLoading: query.isLoading,
    isUpdating: create.isPending || update.isPending || remove.isPending,
    error: query.error ?? create.error ?? update.error ?? remove.error,
    create: (input: CreateEmployeeRequest) => create.mutateAsync(input),
    update: (employeeId: string, input: UpdateEmployeeRequest) =>
      update.mutateAsync({ employeeId, input }),
    remove: (employeeId: string) => remove.mutateAsync(employeeId),
    /** Delete or deactivate many people; the administrator's password is required. */
    bulk: bulk.mutateAsync,
    isBulkUpdating: bulk.isPending,
    bulkError: bulk.error,
    resetBulk: bulk.reset,
  };
}

/** Department names a person can be placed in (from Departments & approvers). */
export function useDepartmentNames() {
  const { request, user } = useAuth();
  const canRead = user?.permissions.includes('employee:read') ?? false;
  const query = useQuery({
    queryKey: ['departments', 'names'],
    queryFn: () => request<DepartmentNamesDto>('/api/v1/employees/departments'),
    enabled: canRead,
    staleTime: 60_000,
  });
  return { departments: query.data?.departments ?? [], isLoading: query.isLoading };
}
