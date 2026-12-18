import type {
  AttendanceSources,
  AttendanceSourcesDto,
  UpdateAttendanceSourcesResult,
} from '@gnomon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from './auth';

/** Which punch sources (biometric, access card) count towards attendance. */
export function useAttendanceSources() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canManage = (user?.permissions ?? []).includes('policy:manage');
  const query = useQuery({
    queryKey: ['attendance-sources'],
    queryFn: () => request<AttendanceSourcesDto>('/api/v1/attendance-sources'),
    enabled: Boolean(user),
    staleTime: 60_000,
  });
  const save = useMutation({
    mutationFn: (sources: AttendanceSources) =>
      request<UpdateAttendanceSourcesResult>('/api/v1/attendance-sources', {
        method: 'PUT',
        body: JSON.stringify(sources),
      }),
    // Today's days were recalculated: everything showing attendance may change.
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return {
    data: query.data,
    current: query.data?.current ?? { biometric: true, accessCard: true },
    isLoading: query.isLoading,
    error: query.error ?? save.error,
    canManage,
    isSaving: save.isPending,
    save: (sources: AttendanceSources) => save.mutateAsync(sources),
  };
}
