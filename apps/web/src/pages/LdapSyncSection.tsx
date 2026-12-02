import { defaultLdapSyncFilter, type LdapSyncResult } from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Collapse,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { ChevronDown, Eye, RefreshCw, Save, UserMinus, UsersRound } from 'lucide-react';
import { useEffect, useState } from 'react';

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
  const [excluded, setExcluded] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [preview, setPreview] = useState<LdapSyncResult | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!sync) return;
    setEnabled(sync.enabled);
    setFilter(sync.filter);
    setExcluded(sync.excluded.join('\n'));
  }, [sync]);

  if (!ldap.canManage || !ldap.settings?.configured) return null;

  const saveSettings = async (overrides: { excluded?: string[]; enabled?: boolean } = {}) => {
    await ldap.saveSync.mutateAsync({
      enabled: overrides.enabled ?? enabled,
      filter: filter.trim(),
      excluded: overrides.excluded ?? parseList(excluded),
    });
  };

  const runPreview = async () => {
    setPreview(await ldap.runSync.mutateAsync(true));
  };

  const exclude = async (username: string) => {
    const next = [...parseList(excluded), username];
    setExcluded(next.join('\n'));
    await saveSettings({ excluded: next });
    await runPreview();
  };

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
                Every night at 02:00 IST, everyone enabled in the directory gets a Gnomon login with
                the Employee role (existing people are linked, never duplicated). Accounts disabled
                or removed in the directory are disabled here, and re-enabled if they come back. If
                a run would disable more than 10% of accounts at once, nobody is disabled and admins
                are told instead. Always preview before the first sync.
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
            label="Accounts to ignore"
            value={excluded}
            onChange={(event) => setExcluded(event.target.value)}
            helperText="One per line: a login name (e.g. guestwifi) or a whole OU (e.g. OU=service-accounts). Ignored accounts are never added or disabled."
            slotProps={{ htmlInput: { style: { fontFamily: 'var(--g-mono)', fontSize: 12.5 } } }}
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
              onExclude={(name) => void exclude(name).catch(() => undefined)}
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

function SyncResultView({
  result,
  onExclude,
}: {
  result: LdapSyncResult;
  onExclude: (username: string) => void;
}) {
  if (!result.ok) return <Alert severity="error">{result.message}</Alert>;
  const counts: Array<[string, number]> = [
    ['Directory accounts', result.directoryUsers],
    ['Ignored', result.excludedCount],
    ['Will be added', result.created],
    ['Will be linked', result.linked],
    ['Will be disabled', result.deactivated],
    ['Will be re-enabled', result.reactivated],
  ];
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
      {result.samples.created.length > 0 && (
        <Box>
          <Typography sx={{ fontSize: 12.5, fontWeight: 750 }}>
            {result.dryRun ? 'People who will be added' : 'People added'} — exclude any that are not
            employees (service, test or shared accounts)
          </Typography>
          <Box
            sx={{
              mt: 1,
              maxHeight: 280,
              overflowY: 'auto',
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', md: 'repeat(2, 1fr)', xl: 'repeat(3, 1fr)' },
              gap: 0.5,
            }}
          >
            {result.samples.created.map((person) => (
              <Stack
                key={person.username}
                direction="row"
                sx={{
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 1,
                  px: 1,
                  py: 0.5,
                  borderRadius: '8px',
                  '&:hover': { bgcolor: 'action.hover' },
                }}
              >
                <Typography noWrap sx={{ fontSize: 12.5 }}>
                  {person.name}{' '}
                  <Box
                    component="span"
                    sx={{ color: 'text.secondary', fontFamily: 'var(--g-mono)' }}
                  >
                    {person.username}
                  </Box>
                </Typography>
                {result.dryRun && (
                  <Button
                    size="small"
                    color="inherit"
                    startIcon={<UserMinus size={13} />}
                    onClick={() => onExclude(person.username)}
                    sx={{ minHeight: 26, fontSize: 11.5 }}
                  >
                    Exclude
                  </Button>
                )}
              </Stack>
            ))}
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
      {result.skipped.length > 0 && (
        <Alert severity="warning">
          {result.skipped.length} not changed:{' '}
          {result.skipped
            .slice(0, 5)
            .map((item) => `${item.name} (${item.reason})`)
            .join('; ')}
        </Alert>
      )}
    </Stack>
  );
}
