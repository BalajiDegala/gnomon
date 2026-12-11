import type {
  ImportSitePreferencesRequest,
  ImportSitePreferencesResult,
  SitePreferencesFile,
} from '@gnomon/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { useAuth } from './auth';

/** Download and upload all site preferences as one JSON file. */
export function useSitePreferencesTransfer() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const canManage = user?.permissions.includes('settings:system') ?? false;
  const exportFile = useMutation({
    mutationFn: () =>
      request<{ file: SitePreferencesFile }>('/api/v1/administration/site-preferences/export').then(
        (response) => response.file,
      ),
  });
  const importFile = useMutation({
    mutationFn: (input: ImportSitePreferencesRequest) =>
      request<{ result: ImportSitePreferencesResult }>(
        '/api/v1/administration/site-preferences/import',
        { method: 'POST', body: JSON.stringify(input) },
      ).then((response) => response.result),
    onSuccess: (result) => {
      // Every section on the page may have changed.
      if (result.dryRun) return;
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ['administration'] }),
        queryClient.invalidateQueries({ queryKey: ['tips-settings'] }),
        queryClient.invalidateQueries({ queryKey: ['timecard'] }),
      ]);
    },
  });
  return {
    canManage,
    exportFile: exportFile.mutateAsync,
    isExporting: exportFile.isPending,
    exportError: exportFile.error,
    importFile: importFile.mutateAsync,
    isImporting: importFile.isPending,
    importError: importFile.error,
    resetImport: importFile.reset,
  };
}
