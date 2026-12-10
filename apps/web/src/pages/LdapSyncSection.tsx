import {
  defaultLdapSyncFilter,
  isSingleAccountExclusion,
  ldapSyncNoEmpIdReason,
  type LdapSyncResult,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  CircularProgress,
  Collapse,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import {
  ChevronDown,
  Eye,
  RefreshCw,
  Save,
  Search,
  UserMinus,
  UserPlus,
  UsersRound,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { ConfirmDialog } from '../components/ConfirmDialog';
import { useLdapSettings } from '../lib/ldap';

function formatWhen(iso: string) {
  return new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

const parseList = (text: string) =>
  [...new Set(text.split(/[\n,;]+/).map((item) => item.trim()))].filter(Boolean);

/**
 * Daily directory sync: everyone enabled in the directory gets a Gnomon login,
 * and accounts disabled or removed there are disabled here. Preview first.
 */
export function LdapSyncSection({ onSaved }: { onSaved: (message: string) => void }) {
  const ldap = useLdapSettings();
  const sync = ldap.settings?.sync;
  const [enabled, setEnabled] = useState(false);
  const [filter, setFilter] = useState(defaultLdapSyncFilter);
  /** Patterns (temp*) and OUs, edited as text. */
  const [excludedRules, setExcludedRules] = useState('');
  /** Individual login names, managed as a list (bulk exclude / include back). */
  const [excludedAccounts, setExcludedAccounts] = useState<string[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [preview, setPreview] = useState<LdapSyncResult | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!sync) return;
    setEnabled(sync.enabled);
    setFilter(sync.filter);
    setExcludedRules(sync.excluded.filter((rule) => !isSingleAccountExclusion(rule)).join('\n'));
    setExcludedAccounts(sync.excluded.filter(isSingleAccountExclusion));
  }, [sync]);

  if (!ldap.canManage || !ldap.settings?.configured) return null;

  const saveSettings = async (overrides: { accounts?: string[]; enabled?: boolean } = {}) => {
    await ldap.saveSync.mutateAsync({
      enabled: overrides.enabled ?? enabled,
      filter: filter.trim(),
      excluded: [
        ...new Set([...parseList(excludedRules), ...(overrides.accounts ?? excludedAccounts)]),
      ],
    });
  };

  const runPreview = async () => {
    setPreview(await ldap.runSync.mutateAsync(true));
  };

  /** One save and one preview refresh, however many people are excluded or included. */
  const changeAccounts = async (next: string[]) => {
    const unique = [...new Set(next.map((name) => name.trim()).filter(Boolean))];
    setExcludedAccounts(unique);
    await saveSettings({ accounts: unique });
    await runPreview();
  };
  const excludeMany = (usernames: string[]) => changeAccounts([...excludedAccounts, ...usernames]);
  const includeMany = (usernames: string[]) => {
    const remove = new Set(usernames.map((name) => name.toLowerCase()));
    return changeAccounts(excludedAccounts.filter((name) => !remove.has(name.toLowerCase())));
  };
  const busy = ldap.saveSync.isPending || ldap.runSync.isPending;

  const error = ldap.saveSync.error ?? ldap.runSync.error;
  const lastRun = sync?.lastRun;

  return (
    <Card sx={{ boxShadow: 'none' }}>
      <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
        <Stack
          direction={{ xs: 'column', md: 'row' }}
          sx={{ justifyContent: 'space-between', gap: 2 }}
        >
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
            <Box
              sx={{
                width: 38,
                height: 38,
                flex: '0 0 auto',
                display: 'grid',
                placeItems: 'center',
                borderRadius: '10px',
                bgcolor: 'var(--g-accent-soft)',
                color: 'primary.dark',
              }}
            >
              <UsersRound size={18} />
            </Box>
            <Box>
              <Typography sx={{ fontSize: 15, fontWeight: 800 }}>Daily directory sync</Typography>
              <Typography sx={{ mt: 0.35, color: 'text.secondary', fontSize: 11.5, maxWidth: 720 }}>
                Every night at 02:00 IST, people already in Gnomon (from the users CSV or earlier)
                get a directory login with the Employee role; their details are not changed. Someone
                new is added only if the directory has an Emp ID for them (the Employee ID attribute
                in the directory settings); everyone else is skipped. Accounts disabled or removed
                in the directory are disabled here, and re-enabled if they come back. If a run would
                disable more than 10% of accounts at once, nobody is disabled and admins are told
                instead. Always preview before the first sync.
              </Typography>
            </Box>
          </Stack>
          <Chip
            size="small"
            label={sync?.enabled ? 'Nightly sync on' : 'Nightly sync off'}
            color={sync?.enabled ? 'success' : 'default'}
            sx={{ fontWeight: 700 }}
          />
        </Stack>

        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error.message}
          </Alert>
        )}

        <Stack spacing={2} sx={{ mt: 2.5 }}>
          <FormControlLabel
            control={
              <Switch checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            }
            label="Sync with the directory every night"
          />
          <TextField
            size="small"
            multiline
            minRows={2}
            label="Ignore rules"
            value={excludedRules}
            onChange={(event) => setExcludedRules(event.target.value)}
            helperText="One per line: a login pattern with * (e.g. temp* or *.test) or a whole OU (e.g. OU=service-accounts). Matching accounts are never added or disabled, including new ones in future syncs."
            slotProps={{ htmlInput: { style: { fontFamily: 'var(--g-mono)', fontSize: 12.5 } } }}
          />
          <ExcludedAccounts
            accounts={excludedAccounts}
            busy={busy}
            onInclude={(names) => void includeMany(names).catch(() => undefined)}
          />
          <Box>
            <Button
              size="small"
              color="inherit"
              endIcon={
                <ChevronDown
                  size={15}
                  style={{ transform: showAdvanced ? 'rotate(180deg)' : undefined }}
                />
              }
              onClick={() => setShowAdvanced((value) => !value)}
            >
              Sync search filter
            </Button>
            <Collapse in={showAdvanced}>
              <TextField
                fullWidth
                size="small"
                sx={{ mt: 1.5 }}
                label="Directory search for the sync"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                helperText="Searched under the base DN above. The default takes person accounts that have an email address."
                slotProps={{ htmlInput: { style: { fontFamily: 'var(--g-mono)' } } }}
              />
            </Collapse>
          </Box>

          <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <Button
              variant="outlined"
              color="inherit"
              disabled={ldap.runSync.isPending}
              startIcon={
                ldap.runSync.isPending && ldap.runSync.variables ? (
                  <CircularProgress size={15} />
                ) : (
                  <Eye size={15} />
                )
              }
              onClick={() =>
                void saveSettings()
                  .then(runPreview)
                  .catch(() => undefined)
              }
            >
              Preview changes
            </Button>
            <Button
              variant="outlined"
              color="inherit"
              disabled={!preview?.ok || ldap.runSync.isPending}
              startIcon={<RefreshCw size={15} />}
              onClick={() => setConfirming(true)}
            >
              Sync now
            </Button>
            <Button
              variant="contained"
              disabled={ldap.saveSync.isPending}
              startIcon={
                ldap.saveSync.isPending ? <CircularProgress size={15} /> : <Save size={15} />
              }
              onClick={() =>
                void saveSettings()
                  .then(() => onSaved('Directory sync settings saved.'))
                  .catch(() => undefined)
              }
            >
              Save sync settings
            </Button>
          </Stack>

          {preview && (
            <SyncResultView
              result={preview}
              busy={busy}
              onExclude={(names) => void excludeMany(names).catch(() => undefined)}
            />
          )}
          {!preview && lastRun && (
            <Alert severity={lastRun.ok ? (lastRun.heldBack ? 'warning' : 'success') : 'error'}>
              Last sync {formatWhen(lastRun.at)}: {lastRun.message}
            </Alert>
          )}
        </Stack>
      </CardContent>

      <ConfirmDialog
        open={confirming}
        title="Sync with the directory now?"
        confirmLabel="Sync now"
        busy={ldap.runSync.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          void ldap.runSync
            .mutateAsync(false)
            .then((result) => {
              setPreview(result);
              onSaved(`Directory sync: ${result.message}.`);
            })
            .catch(() => undefined)
            .finally(() => setConfirming(false));
        }}
      >
        {preview
          ? `${preview.created} people will be added with a login, ${preview.linked} linked, ${preview.deactivated} disabled and ${preview.reactivated} re-enabled.`
          : 'Preview the changes first.'}
      </ConfirmDialog>
    </Card>
  );
}

/** Case-insensitive match on display name or login name; every word must match. */
function matchesSearch(person: { name: string; username: string }, search: string): boolean {
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${person.name} ${person.username}`.toLowerCase();
  return terms.every((term) => text.includes(term));
}

/** Individually excluded logins, with "include back" for one, several or all. */
function ExcludedAccounts({
  accounts,
  busy,
  onInclude,
}: {
  accounts: string[];
  busy: boolean;
  onInclude: (usernames: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const visible = useMemo(
    () => accounts.filter((name) => matchesSearch({ name, username: name }, search)),
    [accounts, search],
  );
  useEffect(() => {
    setSelected((current) => new Set([...current].filter((name) => accounts.includes(name))));
  }, [accounts]);
  if (accounts.length === 0) return null;
  const toggle = (name: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  return (
    <Box sx={{ p: 1.5, border: '1px solid var(--g-border)', borderRadius: '12px' }}>
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        sx={{ gap: 1, alignItems: { md: 'center' }, justifyContent: 'space-between' }}
      >
        <Typography sx={{ fontSize: 12.5, fontWeight: 750 }}>
          Excluded accounts ({accounts.length})
        </Typography>
        <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
          <TextField
            size="small"
            placeholder="Search excluded"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            slotProps={{
              input: { startAdornment: <Search size={14} style={{ marginRight: 6 }} /> },
            }}
            sx={{ width: 200 }}
          />
          <Button
            size="small"
            color="inherit"
            disabled={busy || selected.size === 0}
            startIcon={<UserPlus size={14} />}
            onClick={() => onInclude([...selected])}
          >
            Include selected ({selected.size})
          </Button>
          <Button
            size="small"
            color="inherit"
            disabled={busy || visible.length === 0}
            startIcon={<UserPlus size={14} />}
            onClick={() => onInclude(visible)}
          >
            {search.trim() ? `Include all shown (${visible.length})` : 'Include all'}
          </Button>
        </Stack>
      </Stack>
      <Box
        sx={{
          mt: 1,
          maxHeight: 200,
          overflowY: 'auto',
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', md: 'repeat(2, 1fr)', xl: 'repeat(3, 1fr)' },
        }}
      >
        {visible.map((name) => (
          <FormControlLabel
            key={name}
            sx={{ m: 0 }}
            control={
              <Checkbox size="small" checked={selected.has(name)} onChange={() => toggle(name)} />
            }
            label={
              <Typography noWrap sx={{ fontSize: 12.5, fontFamily: 'var(--g-mono)' }}>
                {name}
              </Typography>
            }
          />
        ))}
      </Box>
    </Box>
  );
}

function SyncResultView({
  result,
  busy,
  onExclude,
}: {
  result: LdapSyncResult;
  busy: boolean;
  onExclude: (usernames: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const people = result.samples.created;
  const visible = useMemo(
    () => people.filter((person) => matchesSearch(person, search)),
    [people, search],
  );
  // A fresh preview: forget selections for people no longer listed.
  useEffect(() => {
    const listed = new Set(people.map((person) => person.username));
    setSelected((current) => new Set([...current].filter((name) => listed.has(name))));
  }, [people]);
  if (!result.ok) return <Alert severity="error">{result.message}</Alert>;
  const noEmpId = result.skipped.filter((item) => item.reason === ldapSyncNoEmpIdReason);
  const otherSkipped = result.skipped.filter((item) => item.reason !== ldapSyncNoEmpIdReason);
  const counts: Array<[string, number]> = [
    ['Directory accounts', result.directoryUsers],
    ['Ignored', result.excludedCount],
    ['Will be added', result.created],
    ['Will be linked', result.linked],
    ['Will be disabled', result.deactivated],
    ['Will be re-enabled', result.reactivated],
  ];
  const toggle = (username: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(username)) next.delete(username);
      else next.add(username);
      return next;
    });
  const allVisibleSelected =
    visible.length > 0 && visible.every((person) => selected.has(person.username));
  return (
    <Stack spacing={1.5}>
      <Alert severity={result.heldBack ? 'warning' : 'info'}>
        {result.dryRun ? 'Preview — nothing has changed yet. ' : 'Done. '}
        {result.message}.
      </Alert>
      <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap' }}>
        {counts.map(([label, value]) => (
          <Chip key={label} size="small" variant="outlined" label={`${label}: ${value}`} />
        ))}
      </Stack>
      {people.length > 0 && (
        <Box>
          <Typography sx={{ fontSize: 12.5, fontWeight: 750 }}>
            {result.dryRun ? 'People who will be added' : 'People added'} — exclude any that are not
            employees (service, test or shared accounts)
          </Typography>
          {result.dryRun && (
            <Stack
              direction={{ xs: 'column', md: 'row' }}
              sx={{ mt: 1, gap: 1, alignItems: { md: 'center' } }}
            >
              <TextField
                size="small"
                placeholder="Search name or login (e.g. temp)"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                slotProps={{
                  input: { startAdornment: <Search size={14} style={{ marginRight: 6 }} /> },
                }}
                sx={{ width: { md: 280 } }}
              />
              <FormControlLabel
                sx={{ m: 0 }}
                control={
                  <Checkbox
                    size="small"
                    checked={allVisibleSelected}
                    indeterminate={
                      !allVisibleSelected && visible.some((p) => selected.has(p.username))
                    }
                    onChange={() =>
                      setSelected((current) => {
                        const next = new Set(current);
                        for (const person of visible) {
                          if (allVisibleSelected) next.delete(person.username);
                          else next.add(person.username);
                        }
                        return next;
                      })
                    }
                  />
                }
                label={
                  <Typography sx={{ fontSize: 12.5 }}>
                    {search.trim()
                      ? `Select all shown (${visible.length})`
                      : `Select all (${visible.length})`}
                  </Typography>
                }
              />
              <Button
                size="small"
                color="inherit"
                disabled={selected.size === 0}
                onClick={() => setSelected(new Set())}
              >
                Clear selection
              </Button>
              <Box sx={{ flex: 1 }} />
              <Button
                size="small"
                variant="contained"
                color="warning"
                disabled={busy || selected.size === 0}
                startIcon={busy ? <CircularProgress size={13} /> : <UserMinus size={14} />}
                onClick={() => onExclude([...selected])}
              >
                Exclude selected ({selected.size})
              </Button>
            </Stack>
          )}
          <Box
            sx={{
              mt: 1,
              maxHeight: 320,
              overflowY: 'auto',
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', md: 'repeat(2, 1fr)', xl: 'repeat(3, 1fr)' },
              gap: 0.25,
            }}
          >
            {visible.map((person) => (
              <Stack
                key={person.username}
                direction="row"
                onClick={result.dryRun ? () => toggle(person.username) : undefined}
                sx={{
                  alignItems: 'center',
                  gap: 0.5,
                  px: 0.5,
                  borderRadius: '8px',
                  cursor: result.dryRun ? 'pointer' : 'default',
                  bgcolor: selected.has(person.username) ? 'action.selected' : 'transparent',
                  '&:hover': { bgcolor: 'action.hover' },
                }}
              >
                {result.dryRun && (
                  <Checkbox
                    size="small"
                    checked={selected.has(person.username)}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => toggle(person.username)}
                    slotProps={{ input: { 'aria-label': `Select ${person.name}` } }}
                  />
                )}
                <Typography noWrap sx={{ fontSize: 12.5, py: result.dryRun ? 0 : 0.5 }}>
                  {person.name}{' '}
                  <Box
                    component="span"
                    sx={{ color: 'text.secondary', fontFamily: 'var(--g-mono)' }}
                  >
                    {person.username}
                  </Box>
                </Typography>
              </Stack>
            ))}
            {visible.length === 0 && (
              <Typography sx={{ p: 1, fontSize: 12, color: 'text.secondary' }}>
                No one matches the search.
              </Typography>
            )}
          </Box>
        </Box>
      )}
      {(['deactivated', 'reactivated', 'linked'] as const).map((key) =>
        result.samples[key].length ? (
          <Typography key={key} sx={{ fontSize: 12, color: 'text.secondary' }}>
            {key === 'deactivated' ? 'Disabled' : key === 'reactivated' ? 'Re-enabled' : 'Linked'}:{' '}
            {result.samples[key].map((person) => person.name).join(', ')}
            {result[key] > result.samples[key].length
              ? ` and ${result[key] - result.samples[key].length} more`
              : ''}
          </Typography>
        ) : null,
      )}
      {noEmpId.length > 0 && (
        <Alert severity="info">
          {noEmpId.length} {noEmpId.length === 1 ? 'person' : 'people'} in the directory{' '}
          {result.dryRun ? 'will not be' : 'were not'} added because the directory has no Emp ID for
          them (add them through the users CSV if they should be in Gnomon):{' '}
          {noEmpId
            .slice(0, 8)
            .map((item) => item.name)
            .join(', ')}
          {noEmpId.length > 8 ? ` and ${noEmpId.length - 8} more` : ''}
        </Alert>
      )}
      {otherSkipped.length > 0 && (
        <Alert severity="warning">
          {otherSkipped.length} not changed:{' '}
          {otherSkipped
            .slice(0, 5)
            .map((item) => `${item.name} (${item.reason})`)
            .join('; ')}
        </Alert>
      )}
    </Stack>
  );
}
