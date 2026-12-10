import type {
  CreateLeaveRequest,
  HolidayDto,
  LeaveApprovalRoutePreviewDto,
  LeaveAttachmentContentDto,
  LeaveBalanceDto,
  LeaveDecisionRequest,
  LeaveLedgerEntryDto,
  LeaveRulesDto,
  LeaveRequestDto,
  LeaveWorkCheckDto,
} from '@gnomon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from './auth';

interface MyLeavesResponse {
  requests: LeaveRequestDto[];
  balances: LeaveBalanceDto[];
  holidays: HolidayDto[];
  approvalRoute: LeaveApprovalRoutePreviewDto;
  rules?: LeaveRulesDto;
  history?: LeaveLedgerEntryDto[];
}

interface LeaveListResponse {
  requests: LeaveRequestDto[];
}

interface LeaveResponse {
  request: LeaveRequestDto;
}

async function refreshLeaveQueries(queryClient: ReturnType<typeof useQueryClient>) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['leaves'] }),
    queryClient.invalidateQueries({ queryKey: ['leave-approvals'] }),
    queryClient.invalidateQueries({ queryKey: ['calendar'] }),
    queryClient.invalidateQueries({ queryKey: ['timecard', 'today'] }),
    queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  ]);
}

export function useMyLeaves(year: number) {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canCreate = user?.permissions.includes('leave:create') ?? false;
  const query = useQuery({
    queryKey: ['leaves', 'mine', year],
    queryFn: () => request<MyLeavesResponse>(`/api/v1/leaves/mine?year=${year}`),
    enabled: canCreate,
  });
  const create = useMutation({
    mutationFn: (input: CreateLeaveRequest) =>
      request<LeaveResponse>('/api/v1/leaves', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => refreshLeaveQueries(queryClient),
  });
  const cancel = useMutation({
    mutationFn: (requestId: string) =>
      request<LeaveResponse>(`/api/v1/leaves/${requestId}/cancel`, { method: 'POST' }),
    onSuccess: () => refreshLeaveQueries(queryClient),
  });

  return {
    canCreate,
    requests: query.data?.requests ?? [],
    balances: query.data?.balances ?? [],
    holidays: query.data?.holidays ?? [],
    approvalRoute: query.data?.approvalRoute ?? null,
    /** Leave types this person may not apply for, with the reason. */
    rules: query.data?.rules ?? null,
    /** Credits, grants, carry forward, lapses and expiries this year. */
    history: query.data?.history ?? [],
    isLoading: query.isLoading,
    isUpdating: create.isPending || cancel.isPending,
    error: query.error ?? create.error ?? cancel.error,
    create: (input: CreateLeaveRequest) => create.mutateAsync(input),
    cancel: (requestId: string) => cancel.mutateAsync(requestId),
    /** Days in the range that already have recorded work (to confirm before applying). */
    checkRecordedWork: (startDate: string, endDate: string) =>
      request<LeaveWorkCheckDto>(
        `/api/v1/leaves/work-check?startDate=${startDate}&endDate=${endDate}`,
      ).then((response) => response.days),
  };
}

export function useLeaveApprovals() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canApprove = user?.permissions.includes('leave:approve') ?? false;
  const query = useQuery({
    queryKey: ['leave-approvals'],
    queryFn: () => request<LeaveListResponse>('/api/v1/approvals/leaves'),
    enabled: canApprove,
  });
  const history = useQuery({
    queryKey: ['leave-approvals', 'history'],
    queryFn: () => request<LeaveListResponse>('/api/v1/approvals/leaves/history'),
    enabled: canApprove,
  });
  const decision = useMutation({
    mutationFn: ({ requestId, input }: { requestId: string; input: LeaveDecisionRequest }) =>
      request<LeaveResponse>(`/api/v1/approvals/leaves/${requestId}/decision`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => refreshLeaveQueries(queryClient),
  });

  return {
    canApprove,
    requests: query.data?.requests ?? [],
    history: history.data?.requests ?? [],
    isLoading: query.isLoading,
    isHistoryLoading: history.isLoading,
    isUpdating: decision.isPending,
    error: query.error ?? decision.error,
    historyError: history.error,
    decide: (requestId: string, input: LeaveDecisionRequest) =>
      decision.mutateAsync({ requestId, input }),
  };
}

interface LeaveAttachmentResponse {
  attachment: LeaveAttachmentContentDto;
}

export const LEAVE_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const LEAVE_ATTACHMENT_ACCEPT = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png';

/** Upload, open and remove documents (e.g. medical certificates) on leave requests. */
export function useLeaveAttachments() {
  const { request } = useAuth();
  const queryClient = useQueryClient();
  const upload = useMutation({
    mutationFn: async ({ requestId, file }: { requestId: string; file: File }) =>
      request<LeaveResponse>(`/api/v1/leaves/${requestId}/attachments`, {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-file-name': encodeURIComponent(file.name),
        },
        body: await file.arrayBuffer(),
      }),
    onSuccess: () => refreshLeaveQueries(queryClient),
  });
  const remove = useMutation({
    mutationFn: ({ requestId, attachmentId }: { requestId: string; attachmentId: string }) =>
      request<LeaveResponse>(`/api/v1/leaves/${requestId}/attachments/${attachmentId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => refreshLeaveQueries(queryClient),
  });
  return {
    isUpdating: upload.isPending || remove.isPending,
    error: upload.error ?? remove.error,
    upload: (requestId: string, file: File) => upload.mutateAsync({ requestId, file }),
    remove: (requestId: string, attachmentId: string) =>
      remove.mutateAsync({ requestId, attachmentId }),
    /** The document's content, to open in a new tab or download. */
    fetch: (requestId: string, attachmentId: string) =>
      request<LeaveAttachmentResponse>(
        `/api/v1/leaves/${requestId}/attachments/${attachmentId}`,
      ).then((response) => response.attachment),
  };
}
