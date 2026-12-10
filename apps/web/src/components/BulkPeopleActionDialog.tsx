import type { BulkEmployeeActionResult, EmployeeDirectoryItemDto } from '@gnomon/shared';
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
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { Lock, Trash2, UserX } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

export type BulkPeopleAction = 'delete' | 'deactivate';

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
  action: BulkPeopleAction;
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
  const verb = result.action === 'delete' ? 'deleted' : 'set to Inactive';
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
