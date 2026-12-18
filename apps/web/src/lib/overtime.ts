import type {
  CompOffDecisionRequest,
  MyOvertimeDto,
  OvertimeAdminActionRequest,
  OvertimeAdminActionResult,
  OvertimeDayDto,
  OvertimeListDto,
  OvertimeListQuery,
  OvertimeSettings,
  OvertimeSettingsDto,
} from '@gnomon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from './auth';

async function refreshOvertime(queryClient: ReturnType<typeof useQueryClient>) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['overtime'] }),
    queryClient.invalidateQueries({ queryKey: ['regularisations'] }),
    queryClient.invalidateQueries({ queryKey: ['regularisation-approvals'] }),
    queryClient.invalidateQueries({ queryKey: ['leave'] }),
    queryClient.invalidateQueries({ queryKey: ['leaves'] }),
    queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  ]);
}

/** The signed-in person's long days, for Catch-up. */
/** The employee's own long days for one year (Comp off page), with the same actions as Catch-up. */
export function useMyCompOffYear(year: number, today: string) {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const enabled = user?.permissions.includes('attendance:self:read') ?? false;
  const from = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const to = yearEnd < today ? yearEnd : today;
  const query = useQuery({
    queryKey: ['overtime', 'mine', 'year', year, to],
    queryFn: () => request<MyOvertimeDto>(`/api/v1/overtime/mine?from=${from}&to=${to}`),
    enabled: enabled && from <= to,
  });
  const requestCompOff = useMutation({
    mutationFn: (workDate: string) =>
      request<{ day: OvertimeDayDto; carrySent: boolean }>('/api/v1/overtime/mine/request', {
        method: 'POST',
        body: JSON.stringify({ workDate }),
      }),
    onSuccess: () => refreshOvertime(queryClient),
  });
  const sendCarry = useMutation({
    mutationFn: (workDate: string) =>
      request<{ day: OvertimeDayDto }>('/api/v1/overtime/mine/carry-forward', {
        method: 'POST',
        body: JSON.stringify({ workDate }),
      }),
    onSuccess: () => refreshOvertime(queryClient),
  });
  return {
    data: query.data,
    items: query.data?.items ?? [],
    isLoading: query.isLoading,
    error: query.error ?? requestCompOff.error ?? sendCarry.error,
    canRequest: user?.permissions.includes('leave:create') ?? false,
    canSendCarry: user?.permissions.includes('regularisation:create') ?? false,
    isUpdating: requestCompOff.isPending || sendCarry.isPending,
    requestCompOff: (workDate: string) => requestCompOff.mutateAsync(workDate),
    sendCarry: (workDate: string) => sendCarry.mutateAsync(workDate),
  };
}

export function useMyOvertime() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const enabled = user?.permissions.includes('attendance:self:read') ?? false;
  const query = useQuery({
    queryKey: ['overtime', 'mine'],
    queryFn: () => request<MyOvertimeDto>('/api/v1/overtime/mine'),
    enabled,
  });
  const requestCompOff = useMutation({
    mutationFn: (workDate: string) =>
      request<{ day: OvertimeDayDto; carrySent: boolean }>('/api/v1/overtime/mine/request', {
        method: 'POST',
        body: JSON.stringify({ workDate }),
      }),
    onSuccess: () => refreshOvertime(queryClient),
  });
  const sendCarry = useMutation({
    mutationFn: (workDate: string) =>
      request<{ day: OvertimeDayDto }>('/api/v1/overtime/mine/carry-forward', {
        method: 'POST',
        body: JSON.stringify({ workDate }),
      }),
    onSuccess: () => refreshOvertime(queryClient),
  });
  return {
    data: query.data,
    items: query.data?.items ?? [],
    isLoading: query.isLoading,
    error: query.error,
    canRequest: user?.permissions.includes('leave:create') ?? false,
    canSendCarry: user?.permissions.includes('regularisation:create') ?? false,
    isUpdating: requestCompOff.isPending || sendCarry.isPending,
    requestCompOff: (workDate: string) => requestCompOff.mutateAsync(workDate),
    sendCarry: (workDate: string) => sendCarry.mutateAsync(workDate),
  };
}

/** Comp off requests waiting for this approver (the same people as leave). */
export function useCompOffApprovals(enabled = true) {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canApprove = user?.permissions.includes('leave:approve') ?? false;
  const pending = useQuery({
    queryKey: ['overtime', 'approvals'],
    queryFn: () => request<{ requests: OvertimeDayDto[] }>('/api/v1/overtime/approvals'),
    enabled: enabled && canApprove,
  });
  const history = useQuery({
    queryKey: ['overtime', 'approvals', 'history'],
    queryFn: () => request<{ requests: OvertimeDayDto[] }>('/api/v1/overtime/approvals/history'),
    enabled: enabled && canApprove,
  });
  const decide = useMutation({
    mutationFn: ({ id, input }: { id: string; input: CompOffDecisionRequest }) =>
      request<{ request: OvertimeDayDto }>(`/api/v1/overtime/approvals/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => refreshOvertime(queryClient),
  });
  return {
    canApprove,
    requests: pending.data?.requests ?? [],
    history: history.data?.requests ?? [],
    isLoading: pending.isLoading,
    isHistoryLoading: history.isLoading,
    error: pending.error ?? decide.error,
    historyError: history.error,
    isUpdating: decide.isPending,
    decide: (id: string, input: CompOffDecisionRequest) => decide.mutateAsync({ id, input }),
  };
}

/** Everyone's long days, for the admin Overtime page. */
export function useOvertimeList(query: OvertimeListQuery) {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canRead = user?.permissions.includes('overtime:read') ?? false;
  const params = new URLSearchParams(
    Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])),
  );
  const list = useQuery({
    queryKey: ['overtime', 'list', query],
    queryFn: () => request<OvertimeListDto>(`/api/v1/overtime?${params.toString()}`),
    enabled: canRead,
  });
  const action = useMutation({
    mutationFn: (input: OvertimeAdminActionRequest) =>
      request<OvertimeAdminActionResult>('/api/v1/overtime/admin-action', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => refreshOvertime(queryClient),
  });
  return {
    data: list.data,
    items: list.data?.items ?? [],
    isLoading: list.isLoading,
    isFetching: list.isFetching,
    error: list.error,
    isActing: action.isPending,
    act: (input: OvertimeAdminActionRequest) => action.mutateAsync(input),
  };
}

export function useOvertimeSettings() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const permissions = user?.permissions ?? [];
  const canManage = permissions.includes('overtime:manage');
  const query = useQuery({
    queryKey: ['overtime', 'settings'],
    queryFn: () => request<OvertimeSettingsDto>('/api/v1/overtime/settings'),
    enabled: canManage || permissions.includes('overtime:read'),
  });
  const save = useMutation({
    mutationFn: (settings: OvertimeSettings) =>
      request<OvertimeSettingsDto>('/api/v1/overtime/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      }),
    onSuccess: () => refreshOvertime(queryClient),
  });
  return {
    data: query.data,
    isLoading: query.isLoading,
    error: query.error ?? save.error,
    canManage,
    isSaving: save.isPending,
    save: (settings: OvertimeSettings) => save.mutateAsync(settings),
  };
}
