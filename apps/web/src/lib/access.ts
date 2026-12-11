import type {
  AccessCatalogDto,
  AccessCondition,
  PermissionCode,
  PersonAccessDto,
  PreviewAccessRuleResponse,
  SaveAccessRoleRequest,
  SaveAccessRuleRequest,
  WhoCanDto,
} from '@gnomon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from './auth';
import { canManageRoles } from './security';

interface CatalogResponse {
  catalog: AccessCatalogDto;
}

const base = '/api/v1/administration/security/access';

/** Roles, automatic rules and the values for attribute conditions. */
export function useAccessCatalog() {
  const { request, user } = useAuth();
  const queryClient = useQueryClient();
  const enabled = canManageRoles(user);
  const queryKey = ['administration', 'access'];
  const query = useQuery({
    queryKey,
    queryFn: () => request<CatalogResponse>(base),
    enabled,
  });
  const onSuccess = (response: CatalogResponse) => {
    queryClient.setQueryData(queryKey, response);
    void queryClient.invalidateQueries({ queryKey: ['administration', 'security'] });
    void queryClient.invalidateQueries({ queryKey: ['administration', 'access-explain'] });
  };
  const send = (path: string, method: string, body?: unknown) =>
    request<CatalogResponse>(`${base}${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const mutation = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body?: unknown }) =>
      send(path, method, body),
    onSuccess,
  });
  const run = (path: string, method: string, body?: unknown) =>
    mutation.mutateAsync({ path, method, body });

  return {
    enabled,
    catalog: query.data?.catalog,
    isLoading: query.isLoading,
    isUpdating: mutation.isPending,
    error: query.error ?? mutation.error,
    clearError: () => mutation.reset(),
    createRole: (input: SaveAccessRoleRequest) => run('/roles', 'POST', input),
    updateRole: (id: string, input: SaveAccessRoleRequest) => run(`/roles/${id}`, 'PUT', input),
    resetRole: (id: string) => run(`/roles/${id}/reset`, 'POST'),
    deleteRole: (id: string) => run(`/roles/${id}`, 'DELETE'),
    createRule: (input: SaveAccessRuleRequest) => run('/rules', 'POST', input),
    updateRule: (id: string, input: SaveAccessRuleRequest) => run(`/rules/${id}`, 'PUT', input),
    toggleRule: (id: string, enabled: boolean) => run(`/rules/${id}`, 'PATCH', { enabled }),
    deleteRule: (id: string) => run(`/rules/${id}`, 'DELETE'),
    previewRule: (appliesTo: AccessCondition[]) =>
      request<{ preview: PreviewAccessRuleResponse }>(`${base}/rules/preview`, {
        method: 'POST',
        body: JSON.stringify({ appliesTo }),
      }).then((response) => response.preview),
  };
}

export function usePersonAccess(employeeId: string) {
  const { request, user } = useAuth();
  return useQuery({
    queryKey: ['administration', 'access-explain', 'person', employeeId],
    queryFn: () =>
      request<{ access: PersonAccessDto }>(
        `${base}/person?employeeId=${encodeURIComponent(employeeId)}`,
      ).then((response) => response.access),
    enabled: canManageRoles(user) && /^[a-f\d]{24}$/i.test(employeeId),
  });
}

export function useWhoCan(permission: PermissionCode | '') {
  const { request, user } = useAuth();
  return useQuery({
    queryKey: ['administration', 'access-explain', 'who', permission],
    queryFn: () =>
      request<{ whoCan: WhoCanDto }>(
        `${base}/who-can?permission=${encodeURIComponent(permission)}`,
      ).then((response) => response.whoCan),
    enabled: canManageRoles(user) && permission !== '',
  });
}
