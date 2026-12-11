import {
  accessRuleScopes,
  permissionCatalog,
  type AccessCondition,
  type AccessRoleDto,
  type AccessRuleDto,
  type AccessRuleScope,
  type PermissionCode,
  type PreviewAccessRuleResponse,
} from '@gnomon/shared';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Paper,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';

import {
  completeConditions,
  ConditionsEditor,
  describeConditions,
} from '../components/access/ConditionsEditor';
import { useAccessCatalog, usePersonAccess, useWhoCan } from '../lib/access';
import { useSecurityAdministration } from '../lib/security';

type View = 'roles' | 'rules' | 'check';

const ruleScopeNames: Record<AccessRuleScope, string> = {
  self: 'Only themself',
  company: 'Everyone',
  own_department: 'Everyone in their own department',
  direct_reports: 'Their direct reports',
  attributes: 'People where…',
};

const areas = [...new Set(permissionCatalog.map((item) => item.area))];
const permissionLabel = (code: string) =>
  permissionCatalog.find((item) => item.code === code)?.label ?? code;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : error ? 'Something went wrong' : '';
}

/** Administration → People & access → Roles & permissions. */
export function RolesPermissionsPage() {
  const access = useAccessCatalog();
  const [view, setView] = useState<View>('roles');

  if (!access.enabled) {
    return <Alert severity="info">You need the Roles & permissions permission for everyone.</Alert>;
  }
  if (access.isLoading || !access.catalog) {
    return (
      <Box sx={{ py: 6, display: 'grid', placeItems: 'center' }}>
        <CircularProgress size={26} />
      </Box>
    );
  }
  return (
    <Stack spacing={2}>
      <Typography sx={{ color: 'text.secondary', fontSize: 13 }}>
        A role is a set of permissions. People get roles directly (on Access &amp; roles) or
        automatically through rules, and each role can be limited to a group of people (for example
        “Department is Roto”).
      </Typography>
      {access.error ? (
        <Alert severity="error" onClose={access.clearError}>
          {errorText(access.error)}
        </Alert>
      ) : null}
      <Tabs value={view} onChange={(_event, value: View) => setView(value)}>
        <Tab value="roles" label={`Roles (${access.catalog.roles.length})`} />
        <Tab value="rules" label={`Automatic rules (${access.catalog.rules.length})`} />
        <Tab value="check" label="Check access" />
      </Tabs>
      {view === 'roles' && <RolesView access={access} />}
      {view === 'rules' && <RulesView access={access} />}
      {view === 'check' && <CheckAccessView />}
    </Stack>
  );
}

type Access = ReturnType<typeof useAccessCatalog>;

// ---------------------------------------------------------------------------
// Roles

function RolesView({ access }: { access: Access }) {
  const catalog = access.catalog!;
  const [editing, setEditing] = useState<AccessRoleDto | 'new' | null>(null);

  return (
    <Stack spacing={1.5}>
      <Box>
        <Button
          variant="contained"
          startIcon={<Plus size={16} />}
          onClick={() => setEditing('new')}
        >
          New role
        </Button>
      </Box>
      {catalog.roles.map((role) => (
        <Paper key={role.id} variant="outlined" sx={{ p: 2 }} data-testid={`role-${role.code}`}>
          <Stack
            direction={{ xs: 'column', md: 'row' }}
            spacing={1.5}
            sx={{ alignItems: { md: 'center' } }}
          >
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography sx={{ fontWeight: 800 }}>{role.name}</Typography>
                <Chip
                  size="small"
                  label={role.isSystem ? 'Built-in' : 'Custom'}
                  variant="outlined"
                />
                {role.customised && <Chip size="small" color="warning" label="Changed" />}
              </Stack>
              <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                {role.description || role.code}
              </Typography>
              <Typography sx={{ fontSize: 12, mt: 0.5 }}>
                {role.permissions.length} permissions · {role.assignedCount} people given directly ·{' '}
                {role.ruleCount} rules
              </Typography>
            </Box>
            <Stack direction="row" spacing={1}>
              <Button
                size="small"
                startIcon={<Pencil size={14} />}
                onClick={() => setEditing(role)}
              >
                Edit
              </Button>
              {role.isSystem && role.customised && (
                <Button
                  size="small"
                  startIcon={<RotateCcw size={14} />}
                  disabled={access.isUpdating}
                  onClick={() => {
                    if (window.confirm(`Put ${role.name} back to its default permissions?`)) {
                      void access.resetRole(role.id).catch(() => undefined);
                    }
                  }}
                >
                  Reset
                </Button>
              )}
              {!role.isSystem && (
                <Button
                  size="small"
                  color="error"
                  startIcon={<Trash2 size={14} />}
                  disabled={access.isUpdating}
                  onClick={() => {
                    if (window.confirm(`Delete the role ${role.name}?`)) {
                      void access.deleteRole(role.id).catch(() => undefined);
                    }
                  }}
                >
                  Delete
                </Button>
              )}
            </Stack>
          </Stack>
        </Paper>
      ))}
      {editing && (
        <RoleDialog
          role={editing === 'new' ? null : editing}
          access={access}
          onClose={() => setEditing(null)}
        />
      )}
    </Stack>
  );
}

function RoleDialog({
  role,
  access,
  onClose,
}: {
  role: AccessRoleDto | null;
  access: Access;
  onClose: () => void;
}) {
  const [code, setCode] = useState(role?.code ?? '');
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [permissions, setPermissions] = useState<PermissionCode[]>(role?.permissions ?? []);
  const [error, setError] = useState('');
  const toggle = (permission: PermissionCode) =>
    setPermissions((current) =>
      current.includes(permission)
        ? current.filter((item) => item !== permission)
        : [...current, permission],
    );
  const removed = role ? role.permissions.filter((item) => !permissions.includes(item)) : [];
  const added = role ? permissions.filter((item) => !role.permissions.includes(item)) : [];

  const save = async () => {
    setError('');
    try {
      const input = { name, description, permissions };
      if (role) await access.updateRole(role.id, input);
      else await access.createRole({ ...input, code: code.trim().toUpperCase() });
      onClose();
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  return (
    <Dialog open fullWidth maxWidth="md" onClose={onClose}>
      <DialogTitle>{role ? `Edit ${role.name}` : 'New role'}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField
              label="Name"
              size="small"
              value={name}
              onChange={(event) => setName(event.target.value)}
              sx={{ flex: 1 }}
            />
            <TextField
              label="Code"
              size="small"
              value={code}
              disabled={Boolean(role)}
              helperText={role ? undefined : 'Capitals, digits and _, e.g. TEAM_SUPERVISOR'}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              sx={{ flex: 1 }}
            />
          </Stack>
          <TextField
            label="Description"
            size="small"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          {areas.map((area) => (
            <Box key={area}>
              <Typography sx={{ fontSize: 12.5, fontWeight: 850, mb: 0.5 }}>{area}</Typography>
              <Box
                sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
                  columnGap: 2,
                }}
              >
                {permissionCatalog
                  .filter((item) => item.area === area)
                  .map((item) => (
                    <FormControlLabel
                      key={item.code}
                      sx={{ alignItems: 'flex-start', m: 0, py: 0.25 }}
                      control={
                        <Checkbox
                          size="small"
                          checked={permissions.includes(item.code)}
                          onChange={() => toggle(item.code)}
                          sx={{ py: 0.25 }}
                        />
                      }
                      label={
                        <Box>
                          <Typography sx={{ fontSize: 12.5, fontWeight: 700 }}>
                            {item.label}
                          </Typography>
                          <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                            {item.description}
                          </Typography>
                        </Box>
                      }
                    />
                  ))}
              </Box>
            </Box>
          ))}
          {role && (added.length > 0 || removed.length > 0) && (
            <Alert severity="info">
              {role.assignedCount} people have this role directly and {role.ruleCount} rules give
              it.
              {added.length > 0 && ` Adds: ${added.map(permissionLabel).join(', ')}.`}
              {removed.length > 0 && ` Removes: ${removed.map(permissionLabel).join(', ')}.`}
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          disabled={access.isUpdating || name.trim().length < 2 || (!role && code.length < 2)}
          onClick={() => void save()}
        >
          Save role
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Rules

function RulesView({ access }: { access: Access }) {
  const catalog = access.catalog!;
  const [editing, setEditing] = useState<AccessRuleDto | 'new' | null>(null);
  const options = catalog.attributeOptions;

  return (
    <Stack spacing={1.5}>
      <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
        Rules give roles automatically and follow changes to departments, approvers and people on
        their own. The three built-in rules can be switched off but not changed.
      </Typography>
      <Box>
        <Button
          variant="contained"
          startIcon={<Plus size={16} />}
          onClick={() => setEditing('new')}
        >
          New rule
        </Button>
      </Box>
      {catalog.rules.map((rule) => (
        <Paper key={rule.id} variant="outlined" sx={{ p: 2 }} data-testid={`rule-${rule.name}`}>
          <Stack
            direction={{ xs: 'column', md: 'row' }}
            spacing={1.5}
            sx={{ alignItems: { md: 'center' } }}
          >
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography sx={{ fontWeight: 800 }}>{rule.name}</Typography>
                {rule.builtIn && <Chip size="small" variant="outlined" label="Built-in" />}
                <Chip size="small" color="primary" variant="outlined" label={rule.roleName} />
              </Stack>
              <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                {rule.builtIn
                  ? rule.description
                  : `Who: ${describeConditions(rule.appliesTo, options, 'Everyone with a login')} · Over: ${
                      rule.scope === 'attributes'
                        ? describeConditions(rule.scopeConditions, options)
                        : ruleScopeNames[rule.scope]
                    }`}
              </Typography>
              <Typography sx={{ fontSize: 12, mt: 0.5 }}>
                {rule.enabled
                  ? `Gives the role to ${rule.matchedCount} people now`
                  : 'Switched off'}
              </Typography>
            </Box>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <FormControlLabel
                label={rule.enabled ? 'On' : 'Off'}
                control={
                  <Switch
                    checked={rule.enabled}
                    disabled={access.isUpdating}
                    slotProps={{ input: { 'aria-label': `${rule.name} on` } }}
                    onChange={(event) =>
                      void access.toggleRule(rule.id, event.target.checked).catch(() => undefined)
                    }
                  />
                }
              />
              {!rule.builtIn && (
                <>
                  <Button
                    size="small"
                    startIcon={<Pencil size={14} />}
                    onClick={() => setEditing(rule)}
                  >
                    Edit
                  </Button>
                  <Button
                    size="small"
                    color="error"
                    startIcon={<Trash2 size={14} />}
                    disabled={access.isUpdating}
                    onClick={() => {
                      if (window.confirm(`Delete the rule ${rule.name}?`)) {
                        void access.deleteRule(rule.id).catch(() => undefined);
                      }
                    }}
                  >
                    Delete
                  </Button>
                </>
              )}
            </Stack>
          </Stack>
        </Paper>
      ))}
      {editing && (
        <RuleDialog
          rule={editing === 'new' ? null : editing}
          access={access}
          onClose={() => setEditing(null)}
        />
      )}
    </Stack>
  );
}

function RuleDialog({
  rule,
  access,
  onClose,
}: {
  rule: AccessRuleDto | null;
  access: Access;
  onClose: () => void;
}) {
  const catalog = access.catalog!;
  const [name, setName] = useState(rule?.name ?? '');
  const [roleCode, setRoleCode] = useState(rule?.roleCode ?? '');
  const [appliesTo, setAppliesTo] = useState<AccessCondition[]>(rule?.appliesTo ?? []);
  const [scope, setScope] = useState<AccessRuleScope>(rule?.scope ?? 'own_department');
  const [scopeConditions, setScopeConditions] = useState<AccessCondition[]>(
    rule?.scopeConditions ?? [],
  );
  const [preview, setPreview] = useState<PreviewAccessRuleResponse | null>(null);
  const [error, setError] = useState('');

  const save = async () => {
    setError('');
    const input = {
      name,
      description: '',
      enabled: rule?.enabled ?? true,
      roleCode,
      appliesTo: completeConditions(appliesTo),
      scope,
      scopeConditions: completeConditions(scopeConditions),
    };
    try {
      if (rule) await access.updateRule(rule.id, input);
      else await access.createRule(input);
      onClose();
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  return (
    <Dialog open fullWidth maxWidth="md" onClose={onClose}>
      <DialogTitle>{rule ? `Edit ${rule.name}` : 'New rule'}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label="Rule name"
            size="small"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <ConditionsEditor
            label="1. Who gets the role"
            emptyText="Everyone with a login."
            value={appliesTo}
            options={catalog.attributeOptions}
            onChange={(value) => {
              setAppliesTo(value);
              setPreview(null);
            }}
          />
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Button
              size="small"
              variant="outlined"
              onClick={() =>
                void access
                  .previewRule(completeConditions(appliesTo))
                  .then(setPreview)
                  .catch((caught) => setError(errorText(caught)))
              }
            >
              Preview who
            </Button>
            {preview && (
              <Typography sx={{ fontSize: 12.5 }} data-testid="rule-preview">
                {preview.matchedCount} people
                {preview.sample.length > 0 &&
                  `: ${preview.sample
                    .slice(0, 8)
                    .map((person) => person.name)
                    .join(', ')}${preview.matchedCount > 8 ? '…' : ''}`}
              </Typography>
            )}
          </Stack>
          <TextField
            select
            label="2. Role"
            size="small"
            value={roleCode}
            onChange={(event) => setRoleCode(event.target.value)}
          >
            {catalog.roles.map((role) => (
              <MenuItem key={role.code} value={role.code}>
                {role.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label="3. Over whom"
            size="small"
            value={scope}
            onChange={(event) => setScope(event.target.value as AccessRuleScope)}
          >
            {accessRuleScopes.map((item) => (
              <MenuItem key={item} value={item}>
                {ruleScopeNames[item]}
              </MenuItem>
            ))}
          </TextField>
          {scope === 'attributes' && (
            <ConditionsEditor
              label="People where"
              emptyText="Add at least one condition."
              value={scopeConditions}
              options={catalog.attributeOptions}
              onChange={setScopeConditions}
            />
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          disabled={
            access.isUpdating ||
            name.trim().length < 2 ||
            !roleCode ||
            (scope === 'attributes' && completeConditions(scopeConditions).length === 0)
          }
          onClick={() => void save()}
        >
          Save rule
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Check access

function CheckAccessView() {
  const security = useSecurityAdministration();
  const [employeeId, setEmployeeId] = useState('');
  const [permission, setPermission] = useState<PermissionCode | ''>('');
  const person = usePersonAccess(employeeId);
  const who = useWhoCan(permission);
  const people = useMemo(
    () =>
      (security.directory?.employees ?? []).map((employee) => ({
        value: employee.employeeId,
        label: `${employee.employeeDisplayName} (${employee.employeeCode})`,
      })),
    [security.directory],
  );

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2 }}>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography sx={{ fontWeight: 850, mb: 1.5 }}>What can this person do?</Typography>
        <Autocomplete
          size="small"
          options={people}
          value={people.find((option) => option.value === employeeId) ?? null}
          onChange={(_event, option) => setEmployeeId(option?.value ?? '')}
          renderInput={(params) => <TextField {...params} label="Person" />}
        />
        {person.isLoading && <CircularProgress size={20} sx={{ mt: 2 }} />}
        {person.data && (
          <Stack spacing={1.25} sx={{ mt: 2 }} data-testid="person-access">
            {!person.data.hasAccount && <Alert severity="info">No login account yet.</Alert>}
            {person.data.grants.map((grant, index) => (
              <Box
                key={index}
                sx={{ borderLeft: '3px solid', borderColor: 'primary.main', pl: 1.25 }}
              >
                <Typography sx={{ fontSize: 13, fontWeight: 800 }}>
                  {grant.roleName} · {grant.scopeLabel}
                </Typography>
                <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                  {grant.reason}
                </Typography>
                <Typography sx={{ fontSize: 12 }}>
                  {grant.permissions.map(permissionLabel).join(', ') || 'No permissions'}
                </Typography>
              </Box>
            ))}
          </Stack>
        )}
      </Paper>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography sx={{ fontWeight: 850, mb: 1.5 }}>Who can do this?</Typography>
        <TextField
          select
          fullWidth
          size="small"
          label="Permission"
          value={permission}
          onChange={(event) => setPermission(event.target.value as PermissionCode)}
        >
          {permissionCatalog.map((item) => (
            <MenuItem key={item.code} value={item.code}>
              {item.area}: {item.label}
            </MenuItem>
          ))}
        </TextField>
        {who.isLoading && <CircularProgress size={20} sx={{ mt: 2 }} />}
        {who.data && (
          <Stack spacing={1} sx={{ mt: 2 }} data-testid="who-can">
            <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
              {who.data.people.length} people
            </Typography>
            {who.data.people.map((row) => (
              <Box key={row.employeeId}>
                <Typography sx={{ fontSize: 13, fontWeight: 800 }}>
                  {row.name} ({row.employeeCode})
                </Typography>
                <Typography sx={{ fontSize: 12 }}>For: {row.scopeLabels.join('; ')}</Typography>
                <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                  {row.reasons.join('; ')}
                </Typography>
              </Box>
            ))}
          </Stack>
        )}
      </Paper>
    </Box>
  );
}
