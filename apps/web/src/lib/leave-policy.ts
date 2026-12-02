import type {
  ApplyLeaveSheetRequest,
  BulkLeaveCreditRequest,
  GrantCompOffRequest,
  LeaveCreditResult,
  LeaveLedgerEntryDto,
  LeavePolicyOverview,
  LeavePolicySettings,
  LeavePolicySettingsDto,
  LeaveSheetResult,
  RunMonthlyCreditRequest,
  UpdateEmploymentRequest,
} from '@gnomon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from './auth';

const base = '/api/v1/administration/leave-policy';
const policyKey = ['administration', 'leave-policy'] as const;
const ledgerKey = ['administration', 'leave-policy', 'ledger'] as const;
const overviewKey = ['administration', 'leave-policy', 'overview'] as const;

/** Leave policy, credits and comp off for Site preferences (policy:manage). */
export function useLeavePolicyAdministration() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canManage = user?.permissions.includes('policy:manage') ?? false;
  const afterCredit = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ledgerKey }),
      queryClient.invalidateQueries({ queryKey: overviewKey }),
      queryClient.invalidateQueries({ queryKey: ['leaves'] }),
      queryClient.invalidateQueries({ queryKey: ['administration', 'leave-balances'] }),
    ]);

  const policy = useQuery({
    queryKey: policyKey,
    queryFn: () => request<{ policy: LeavePolicySettingsDto }>(base).then((body) => body.policy),
    enabled: canManage,
  });
  const ledger = useQuery({
    queryKey: ledgerKey,
    queryFn: () =>
      request<{ entries: LeaveLedgerEntryDto[] }>(`${base}/ledger?limit=30`).then(
        (body) => body.entries,
      ),
    enabled: canManage,
  });
  const save = useMutation({
    mutationFn: (input: LeavePolicySettings) =>
      request<{ policy: LeavePolicySettingsDto }>(base, {
        method: 'PUT',
        body: JSON.stringify(input),
      }).then((body) => body.policy),
    onSuccess: (saved) => queryClient.setQueryData(policyKey, saved),
  });
  const monthlyCredit = useMutation({
    mutationFn: (input: RunMonthlyCreditRequest) =>
      request<{ result: LeaveCreditResult }>(`${base}/monthly-credit`, {
        method: 'POST',
        body: JSON.stringify(input),
      }).then((body) => body.result),
    onSuccess: (result) => {
      if (!result.dryRun) void afterCredit();
    },
  });
  const groupCredit = useMutation({
    mutationFn: (input: BulkLeaveCreditRequest) =>
      request<{ result: LeaveCreditResult }>(`${base}/credits`, {
        method: 'POST',
        body: JSON.stringify(input),
      }).then((body) => body.result),
    onSuccess: (result) => {
      if (!result.dryRun) void afterCredit();
    },
  });
  const compOff = useMutation({
    mutationFn: (input: GrantCompOffRequest) =>
      request<{ entry: LeaveLedgerEntryDto }>(`${base}/comp-off`, {
        method: 'POST',
        body: JSON.stringify(input),
      }).then((body) => body.entry),
    onSuccess: () => void afterCredit(),
  });

  const updateEmployment = useMutation({
    mutationFn: (input: UpdateEmploymentRequest) =>
      request<{ updated: number }>(`${base}/employees`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: overviewKey }),
        queryClient.invalidateQueries({ queryKey: ['employees'] }),
      ]),
  });

  const applySheet = useMutation({
    mutationFn: (input: ApplyLeaveSheetRequest) =>
      request<{ result: LeaveSheetResult }>(`${base}/sheet`, {
        method: 'POST',
        body: JSON.stringify(input),
      }).then((body) => body.result),
    onSuccess: (result) => {
      if (result.dryRun) return;
      void afterCredit();
      void queryClient.invalidateQueries({ queryKey: ['employees'] });
    },
  });

  return {
    canManage,
    applySheet,
    policy,
    ledger,
    save,
    monthlyCredit,
    groupCredit,
    compOff,
    updateEmployment,
  };
}

/** Everyone with their leave rules, balances and the month's credit. */
export function useLeavePolicyOverview(month: string) {
  const { request, user } = useAuth();
  return useQuery({
    queryKey: [...overviewKey, month],
    queryFn: () =>
      request<{ overview: LeavePolicyOverview }>(`${base}/overview?month=${month}`).then(
        (body) => body.overview,
      ),
    enabled: user?.permissions.includes('policy:manage') ?? false,
  });
}

/** Ledger entries, optionally for one person or year. */
export function useLeaveLedger(filter: { employeeId?: string; year?: number; limit?: number }) {
  const { request, user } = useAuth();
  const params = new URLSearchParams();
  if (filter.employeeId) params.set('employeeId', filter.employeeId);
  if (filter.year) params.set('year', String(filter.year));
  params.set('limit', String(filter.limit ?? 500));
  return useQuery({
    queryKey: [...ledgerKey, filter],
    queryFn: () =>
      request<{ entries: LeaveLedgerEntryDto[] }>(`${base}/ledger?${params.toString()}`).then(
        (body) => body.entries,
      ),
    enabled: user?.permissions.includes('policy:manage') ?? false,
  });
}
