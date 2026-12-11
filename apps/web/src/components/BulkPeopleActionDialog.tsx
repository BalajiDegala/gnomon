import {
  bulkEmployeeActionLabels,
  type BulkEmployeeAction,
  type BulkEmployeeActionResult,
  type EmployeeDirectoryItemDto,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { CalendarCheck, CalendarOff, Lock, MapPin, Trash2, UserCheck, UserX } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

export type BulkPeopleAction = BulkEmployeeAction;

/** Actions that need the administrator's password. */
export const passwordActions: ReadonlySet<BulkPeopleAction> = new Set(['delete', 'deactivate']);

/**
 * Confirms deleting or deactivating many people. The administrator must type
 * their own sign-in password; the server checks it before changing anyone.
 */
export function BulkPeopleActionDialog({
  open,
  action,
  people,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  action: 'delete' | 'deactivate';
  people: Pick<EmployeeDirectoryItemDto, 'id' | 'displayName' | 'employeeCode'>[];
  busy: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: (input: { password: string; excludeFromDirectorySync: boolean }) => void;
}) {
  const [password, setPassword] = useState('');
  const [excludeFromSync, setExcludeFromSync] = useState(true);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (!open) {
      setPassword('');
      setTyped('');
      setExcludeFromSync(true);
    }
  }, [open]);
  const deleting = action === 'delete';
  const count = people.length;
  const phrase = deleting ? 'DELETE' : 'DEACTIVATE';
  const canConfirm = password.length > 0 && typed.trim().toUpperCase() === phrase && !busy;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canConfirm) onConfirm({ password, excludeFromDirectorySync: excludeFromSync });
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onCancel} fullWidth maxWidth="sm">
      <Box component="form" onSubmit={submit}>
        <DialogTitle sx={{ fontSize: 18, fontWeight: 850 }}>
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            {deleting ? <Trash2 size={19} /> : <UserX size={19} />}
            {deleting ? `Delete ${count} people?` : `Set ${count} people to Inactive?`}
          </Stack>
        </DialogTitle>
        <DialogContent dividers>
          <Stack spacing={1.75}>
            {error && <Alert severity="error">{error}</Alert>}
            <Alert severity={deleting ? 'error' : 'warning'}>
              {deleting
                ? 'Deleting removes the person, their login and role assignments permanently. People with timecards, timesheets, leave, regularisations or attendance, and people who approve others, are not deleted; you can set them to Inactive instead.'
                : 'Inactive people cannot sign in and are hidden from the active directory. Their history is kept and they can be made Active again.'}
            </Alert>
            <Box
              sx={{
                maxHeight: 150,
                overflowY: 'auto',
                p: 1,
                border: '1px solid var(--g-border)',
                borderRadius: '10px',
                fontSize: 12.5,
              }}
            >
              {people.map((person) => (
                <Typography key={person.id} noWrap sx={{ fontSize: 12.5 }}>
                  {person.displayName}{' '}
                  <Box
                    component="span"
                    sx={{ color: 'text.secondary', fontFamily: 'var(--g-mono)' }}
                  >
                    {person.employeeCode}
                  </Box>
                </Typography>
              ))}
            </Box>
            <FormControlLabel
              control={
                <Checkbox
                  checked={excludeFromSync}
                  onChange={(event) => setExcludeFromSync(event.target.checked)}
                />
              }
              label={
                <Typography sx={{ fontSize: 13 }}>
                  Keep directory (LDAP) accounts out of the nightly sync, so they are not added back
                </Typography>
              }
            />
            <TextField
              size="small"
              label={`Type ${phrase} to confirm`}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
            />
            <TextField
              size="small"
              type="password"
              label="Your password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              helperText="The password you sign in to Gnomon with."
              slotProps={{
                input: { startAdornment: <Lock size={15} style={{ marginRight: 8 }} /> },
              }}
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button color="inherit" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="contained"
            color={deleting ? 'error' : 'warning'}
            disabled={!canConfirm}
            startIcon={busy ? <CircularProgress size={15} color="inherit" /> : undefined}
          >
            {deleting ? `Delete ${count}` : `Set ${count} Inactive`}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

const resultVerbs: Record<BulkPeopleAction, string> = {
  delete: 'deleted',
  deactivate: 'set to Inactive',
  activate: 'made Active',
  count_attendance: 'now counted for attendance (LOP)',
  stop_attendance: 'no longer counted for attendance (LOP)',
  set_location: 'moved to the new location',
};

function PeopleList({
  people,
}: {
  people: Pick<EmployeeDirectoryItemDto, 'id' | 'displayName' | 'employeeCode'>[];
}) {
  return (
    <Box
      sx={{
        maxHeight: 150,
        overflowY: 'auto',
        p: 1,
        border: '1px solid var(--g-border)',
        borderRadius: '10px',
        fontSize: 12.5,
      }}
    >
      {people.map((person) => (
        <Typography key={person.id} noWrap sx={{ fontSize: 12.5 }}>
          {person.displayName}{' '}
          <Box component="span" sx={{ color: 'text.secondary', fontFamily: 'var(--g-mono)' }}>
            {person.employeeCode}
          </Box>
        </Typography>
      ))}
    </Box>
  );
}

function todayIndia(): string {
  // Gnomon's workday starts at 07:00 India time.
  const shifted = new Date(Date.now() + (330 - 420) * 60_000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Confirms a change that needs no password: Activate, start or stop counting
 * attendance (LOP), or set the location.
 */
export function BulkPeopleChangeDialog({
  open,
  action,
  people,
  locations,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  action: Exclude<BulkPeopleAction, 'delete' | 'deactivate'>;
  people: Pick<EmployeeDirectoryItemDto, 'id' | 'displayName' | 'employeeCode'>[];
  locations: { id: string; name: string }[];
  busy: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: (input: { countFrom?: string; locationId?: string | null }) => void;
}) {
  const [countFrom, setCountFrom] = useState(todayIndia());
  const [locationId, setLocationId] = useState('');
  useEffect(() => {
    if (open) {
      setCountFrom(todayIndia());
      setLocationId('');
    }
  }, [open]);
  const count = people.length;
  const icon = {
    activate: <UserCheck size={19} />,
    count_attendance: <CalendarCheck size={19} />,
    stop_attendance: <CalendarOff size={19} />,
    set_location: <MapPin size={19} />,
  }[action];
  const explanation = {
    activate:
      'Active people can sign in again (unless their directory account is disabled). Attendance (LOP) is counted only for people who have it switched on.',
    count_attendance:
      'From the chosen day, every working day without biometric, card or timecard evidence becomes LOP for these people. Days already passed are filled in straight away.',
    stop_attendance:
      'No more LOP days are created for these people, and automatic LOP days with no evidence are removed. Days with attendance, leave or requests are kept.',
    set_location: 'Holidays and policies follow the new location from today.',
  }[action];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (action === 'count_attendance') onConfirm({ countFrom });
    else if (action === 'set_location') onConfirm({ locationId: locationId || null });
    else onConfirm({});
  };
  return (
    <Dialog open={open} onClose={busy ? undefined : onCancel} fullWidth maxWidth="sm">
      <Box component="form" onSubmit={submit} data-testid="bulk-change-dialog">
        <DialogTitle sx={{ fontSize: 18, fontWeight: 850 }}>
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            {icon}
            {bulkEmployeeActionLabels[action]}: {count} {count === 1 ? 'person' : 'people'}
          </Stack>
        </DialogTitle>
        <DialogContent dividers>
          <Stack spacing={1.75}>
            {error && <Alert severity="error">{error}</Alert>}
            <Alert severity={action === 'stop_attendance' ? 'warning' : 'info'}>
              {explanation}
            </Alert>
            <PeopleList people={people} />
            {action === 'count_attendance' && (
              <TextField
                size="small"
                type="date"
                label="Count from"
                value={countFrom}
                onChange={(event) => setCountFrom(event.target.value)}
                helperText="Today, or up to 92 days back."
                slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: todayIndia() } }}
              />
            )}
            {action === 'set_location' && (
              <TextField
                select
                size="small"
                label="Location"
                value={locationId}
                onChange={(event) => setLocationId(event.target.value)}
              >
                <MenuItem value="">No location</MenuItem>
                {locations.map((location) => (
                  <MenuItem key={location.id} value={location.id}>
                    {location.name}
                  </MenuItem>
                ))}
              </TextField>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button color="inherit" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="contained"
            color={action === 'stop_attendance' ? 'warning' : 'primary'}
            disabled={busy || (action === 'count_attendance' && !countFrom)}
            startIcon={busy ? <CircularProgress size={15} color="inherit" /> : undefined}
          >
            {bulkEmployeeActionLabels[action]}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

/** What happened, including people left unchanged and why. */
export function BulkPeopleResult({
  result,
  onDeactivateRemaining,
  onClose,
}: {
  result: BulkEmployeeActionResult;
  onDeactivateRemaining: (ids: string[]) => void;
  onClose: () => void;
}) {
  const deactivatable = result.failed.filter((person) => person.canDeactivate);
  const verb = resultVerbs[result.action];
  return (
    <Alert
      severity={result.failed.length ? 'warning' : 'success'}
      onClose={onClose}
      action={
        deactivatable.length > 0 ? (
          <Button
            color="inherit"
            size="small"
            onClick={() => onDeactivateRemaining(deactivatable.map((person) => person.id))}
          >
            Set these {deactivatable.length} Inactive
          </Button>
        ) : undefined
      }
    >
      {result.done.length} {result.done.length === 1 ? 'person was' : 'people were'} {verb}.
      {result.syncExclusionsAdded > 0 &&
        ` ${result.syncExclusionsAdded} directory login${result.syncExclusionsAdded === 1 ? ' was' : 's were'} added to the sync's ignore list.`}
      {result.failed.length > 0 && (
        <>
          {' '}
          {result.failed.length} unchanged:
          <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5, maxHeight: 140, overflowY: 'auto' }}>
            {result.failed.map((person) => (
              <li key={person.id}>
                {person.name} ({person.employeeCode}): {person.reason}
              </li>
            ))}
          </Box>
        </>
      )}
    </Alert>
  );
}
