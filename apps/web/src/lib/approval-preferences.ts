import type {
  ApprovalRouteImportResponse,
  LeaveBalanceImportResponse,
  TimecardDataImportResponse,
  ApprovalPreferencesDto,
  CreateDepartmentRequest,
  UpdateDepartmentApprovalPolicyRequest,
  UserDirectoryImportResponse,
  UserDirectoryPreview,
} from '@gnomon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from './auth';

interface UsersCsvUpload {
  file: File;
  /** First counted day for new people (YYYY-MM-DD); today when left out. */
  countFrom?: string;
}

interface PreferencesResponse {
  preferences: ApprovalPreferencesDto;
}

export function useApprovalPreferences() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canManage = user?.permissions.includes('approvers:manage') ?? false;
  const canImport = user?.permissions.includes('imports:create') ?? false;
  const query = useQuery({
    queryKey: ['administration', 'approval-preferences'],
    queryFn: () => request<PreferencesResponse>('/api/v1/administration/approval-policies'),
    enabled: canManage,
  });
  const update = useMutation({
    mutationFn: ({
      policyId,
      input,
    }: {
      policyId: string;
      input: UpdateDepartmentApprovalPolicyRequest;
    }) =>
      request<PreferencesResponse>(`/api/v1/administration/approval-policies/${policyId}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    onSuccess: (response) => {
      queryClient.setQueryData(['administration', 'approval-preferences'], response);
    },
  });
  const departments = useMutation({
    mutationFn: (
      change:
        | { kind: 'create'; input: CreateDepartmentRequest }
        | { kind: 'rename'; policyId: string; departmentName: string }
        | { kind: 'merge'; policyId: string; intoPolicyId: string }
        | { kind: 'delete'; policyId: string },
    ) => {
      const base = '/api/v1/administration/approval-policies';
      if (change.kind === 'create') {
        return request<PreferencesResponse>(base, {
          method: 'POST',
          body: JSON.stringify(change.input),
        });
      }
      if (change.kind === 'rename') {
        return request<PreferencesResponse>(`${base}/${change.policyId}/rename`, {
          method: 'POST',
          body: JSON.stringify({ departmentName: change.departmentName }),
        });
      }
      if (change.kind === 'merge') {
        return request<PreferencesResponse>(`${base}/${change.policyId}/merge`, {
          method: 'POST',
          body: JSON.stringify({ intoPolicyId: change.intoPolicyId }),
        });
      }
      return request<PreferencesResponse>(`${base}/${change.policyId}`, { method: 'DELETE' });
    },
    onSuccess: async (response) => {
      queryClient.setQueryData(['administration', 'approval-preferences'], response);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['employees'] }),
        queryClient.invalidateQueries({ queryKey: ['departments'] }),
      ]);
    },
  });
  const usersCsvRequest = async (path: string, { file, countFrom }: UsersCsvUpload) => ({
    method: 'POST',
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'x-file-name': encodeURIComponent(file.name),
      ...(countFrom ? { 'x-count-from': countFrom } : {}),
    },
    body: await file.text(),
    path,
  });
  const validate = useMutation({
    mutationFn: async (input: UsersCsvUpload) => {
      const { path, ...init } = await usersCsvRequest('/api/v1/imports/users/csv/preview', input);
      return request<UserDirectoryPreview>(path, init);
    },
  });
  const upload = useMutation({
    mutationFn: async (input: UsersCsvUpload) => {
      const { path, ...init } = await usersCsvRequest('/api/v1/imports/users/csv', input);
      return request<UserDirectoryImportResponse>(path, init);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['administration', 'approval-preferences'] }),
        queryClient.invalidateQueries({ queryKey: ['employees', 'directory'] }),
        queryClient.invalidateQueries({ queryKey: ['security', 'directory'] }),
        queryClient.invalidateQueries({ queryKey: ['attendance-details'] }),
        queryClient.invalidateQueries({ queryKey: ['calendar'] }),
      ]);
    },
  });
  const approvalRouteUpload = useMutation({
    mutationFn: async (file: File) =>
      request<ApprovalRouteImportResponse>('/api/v1/imports/approval-routes/csv', {
        method: 'POST',
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'x-file-name': encodeURIComponent(file.name),
        },
        body: await file.text(),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['administration', 'approval-preferences'],
      });
    },
  });

  return {
    canManage,
    canImport,
    preferences: query.data?.preferences ?? null,
    isLoading: query.isLoading,
    // users.csv validate/import errors are shown by the import card itself.
    error: query.error ?? update.error ?? approvalRouteUpload.error,
    isSaving: update.isPending,
    // `variables` keep the last request after it finishes; only report it while saving.
    savingPolicyId: update.isPending ? (update.variables?.policyId ?? null) : null,
    update: (policyId: string, input: UpdateDepartmentApprovalPolicyRequest) =>
      update.mutateAsync({ policyId, input }),
    /** Add, rename, merge or remove a department. */
    changeDepartment: departments.mutateAsync,
    isChangingDepartment: departments.isPending,
    departmentError: departments.error,
    resetDepartmentError: departments.reset,
    isUploading: upload.isPending,
    importResult: upload.data,
    upload: (file: File, countFrom?: string) => upload.mutateAsync({ file, countFrom }),
    /** Validate users.csv: what an import would do, without changing anything. */
    validate: (file: File, countFrom?: string) => validate.mutateAsync({ file, countFrom }),
    isValidating: validate.isPending,
    validateError: validate.error,
    resetValidation: validate.reset,
    isUploadingApprovalRoutes: approvalRouteUpload.isPending,
    approvalRouteImportResult: approvalRouteUpload.data,
    uploadApprovalRoutes: (file: File) => approvalRouteUpload.mutateAsync(file),
  };
}

export function useLeaveBalanceImport() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canImport = user?.permissions.includes('imports:create') ?? false;
  const upload = useMutation({
    mutationFn: async (file: File) =>
      request<LeaveBalanceImportResponse>('/api/v1/imports/leave-balances/workbook', {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-file-name': encodeURIComponent(file.name),
        },
        body: await file.arrayBuffer(),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['leaves'] }),
        queryClient.invalidateQueries({ queryKey: ['administration', 'leave-balances'] }),
      ]);
    },
  });
  return {
    canImport,
    isUploading: upload.isPending,
    error: upload.error,
    result: upload.data,
    upload: (file: File) => upload.mutateAsync(file),
  };
}

export function useTimecardDataImport() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canImport = user?.permissions.includes('imports:create') ?? false;
  const upload = useMutation({
    mutationFn: async (file: File) =>
      request<TimecardDataImportResponse>('/api/v1/imports/timecards/json', {
        method: 'POST',
        // Plain text: the API's generic JSON body parser is limited to 1 MB.
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'x-file-name': encodeURIComponent(file.name),
        },
        body: await file.text(),
      }),
    onSuccess: async () => {
      await Promise.all(
        [
          ['timecard'],
          ['timesheet-options'],
          ['timesheet-day'],
          ['timesheet-range'],
          ['team-timesheets'],
          ['attendance-details'],
          ['calendar'],
          ['managed-calendar'],
          ['shows'],
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    },
  });
  return {
    canImport,
    isUploading: upload.isPending,
    error: upload.error,
    result: upload.data,
    upload: (file: File) => upload.mutateAsync(file),
  };
}
