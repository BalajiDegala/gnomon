import {
  employmentTypeLabels,
  type CreditedLeaveType,
  type EmploymentType,
  type LeaveCreditResult,
  type LeavePolicyPerson,
  type ProbationStatus,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';

import { useLeavePolicyAdministration } from '../../lib/leave-policy';
import { indiaToday, monthName } from './grid-tools';

export const creditedTypeNames: Record<CreditedLeaveType, string> = {
  casual: 'Casual/Sick',
  earned: 'Privilege',
  comp_off: 'Comp off',
};

function whoLabel(people: readonly LeavePolicyPerson[]) {
  if (people.length === 1) return people[0]!.name;
  return `${people.length} selected people`;
}

export function CreditSummary({ result }: { result: LeaveCreditResult }) {
  return (
    <Alert severity={result.dryRun ? 'info' : 'success'}>
      {result.dryRun ? 'Preview: ' : 'Done: '}
      {result.entries} credit{result.entries === 1 ? '' : 's'}, {result.totalDays} days in total,
      for {result.employees} {result.employees === 1 ? 'person' : 'people'}
      {result.alreadyDone ? ` (${result.alreadyDone} already credited earlier)` : ''}.
      {result.skipped.length > 0 && (
        <Box component="span" sx={{ display: 'block', mt: 0.5, fontSize: 12 }}>
          Skipped {result.skipped.length}:{' '}
          {result.skipped
            .slice(0, 5)
            .map((row) => `${row.name} — ${row.reason}`)
            .join('; ')}
          {result.skipped.length > 5 ? '…' : ''}
        </Box>
      )}
    </Alert>
  );
}

/** Credit the month for the selected people (or everyone), with a preview first. */
export function CreditMonthDialog({
  open,
  month,
  people,
  onClose,
  onDone,
}: {
  open: boolean;
  month: string;
  /** Empty = everyone. */
  people: readonly LeavePolicyPerson[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const admin = useLeavePolicyAdministration();
  const [preview, setPreview] = useState<LeaveCreditResult | null>(null);
  const employeeIds = people.length ? people.map((person) => person.employeeId) : undefined;

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    admin.monthlyCredit
      .mutateAsync({ month, dryRun: true, employeeIds })
      .then(setPreview)
      .catch(() => undefined);
    // Preview once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, month]);

  const apply = () =>
    admin.monthlyCredit
      .mutateAsync({ month, dryRun: false, employeeIds })
      .then((result) => {
        onDone(
          `${monthName(month)}: ${result.totalDays} days credited to ${result.employees} people.`,
        );
        onClose();
      })
      .catch(() => undefined);

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Credit {monthName(month)}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography sx={{ fontSize: 13.5 }}>
            For {people.length ? whoLabel(people) : 'everyone'}, following the leave policy. People
            already credited for this month are not credited again.
          </Typography>
          {admin.monthlyCredit.error && (
            <Alert severity="error">{admin.monthlyCredit.error.message}</Alert>
          )}
          {preview ? <CreditSummary result={preview} /> : <CircularProgress size={22} />}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="contained"
          disabled={!preview?.entries || admin.monthlyCredit.isPending}
          onClick={() => void apply()}
        >
          Credit {preview?.totalDays ?? ''} days
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** One-off credit for the selected people. */
export function AddLeaveDialog({
  open,
  people,
  onClose,
  onDone,
}: {
  open: boolean;
  people: readonly LeavePolicyPerson[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const admin = useLeavePolicyAdministration();
  const [leaveType, setLeaveType] = useState<CreditedLeaveType>('casual');
  const [days, setDays] = useState('1');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<LeaveCreditResult | null>(null);

  useEffect(() => {
    if (open) {
      setPreview(null);
      setReason('');
    }
  }, [open]);

  const value = Number(days);
  const ready = value >= 0.25 && value <= 30 && reason.trim().length >= 5;
  const run = (dryRun: boolean) =>
    admin.groupCredit.mutateAsync({
      leaveType,
      days: value,
      audience: { type: 'employees', employeeIds: people.map((person) => person.employeeId) },
      reason: reason.trim(),
      dryRun,
    });

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Add leave for {whoLabel(people)}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {admin.groupCredit.error && (
            <Alert severity="error">{admin.groupCredit.error.message}</Alert>
          )}
          <Stack direction="row" spacing={1.5}>
            <TextField
              select
              fullWidth
              label="Leave type"
              value={leaveType}
              onChange={(event) => {
                setLeaveType(event.target.value as CreditedLeaveType);
                setPreview(null);
              }}
            >
              {(Object.keys(creditedTypeNames) as CreditedLeaveType[]).map((type) => (
                <MenuItem key={type} value={type}>
                  {creditedTypeNames[type]}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              label="Days each"
              type="number"
              value={days}
              onChange={(event) => {
                setDays(event.target.value);
                setPreview(null);
              }}
              slotProps={{ htmlInput: { min: 0.25, max: 30, step: 0.25 } }}
              sx={{ width: 140 }}
            />
          </Stack>
          <TextField
            label="Reason (shown to each person)"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setPreview(null);
            }}
            slotProps={{ htmlInput: { maxLength: 300 } }}
          />
          {leaveType === 'comp_off' && (
            <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
              Comp off added here expires after the policy&apos;s comp off period from today.
            </Typography>
          )}
          {preview && <CreditSummary result={preview} />}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button
          color="inherit"
          variant="outlined"
          disabled={!ready || admin.groupCredit.isPending}
          onClick={() =>
            void run(true)
              .then(setPreview)
              .catch(() => undefined)
          }
        >
          Preview
        </Button>
        <Button
          variant="contained"
          disabled={!ready || !preview?.entries || admin.groupCredit.isPending}
          onClick={() =>
            void run(false)
              .then((result) => {
                onDone(
                  `${result.totalDays} days of ${creditedTypeNames[leaveType]} leave added for ${result.employees} people.`,
                );
                onClose();
              })
              .catch(() => undefined)
          }
        >
          Add leave
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Comp off for a worked weekend or holiday, for one or more people. */
export function CompOffDialog({
  open,
  people,
  expiryDays,
  onClose,
  onDone,
}: {
  open: boolean;
  people: readonly LeavePolicyPerson[];
  expiryDays: number;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const admin = useLeavePolicyAdministration();
  const [workedDate, setWorkedDate] = useState(indiaToday());
  const [days, setDays] = useState<0.5 | 1>(1);
  const [reason, setReason] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [failures, setFailures] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setReason('');
      setExpiresOn('');
      setFailures([]);
    }
  }, [open]);

  const defaultExpiry = workedDate
    ? new Date(Date.parse(`${workedDate}T00:00:00Z`) + expiryDays * 86_400_000)
        .toISOString()
        .slice(0, 10)
    : '';
  const ready = Boolean(workedDate) && reason.trim().length >= 5;

  const grant = async () => {
    setBusy(true);
    const failed: string[] = [];
    let granted = 0;
    for (const person of people) {
      try {
        await admin.compOff.mutateAsync({
          employeeId: person.employeeId,
          workedDate,
          days,
          reason: reason.trim(),
          ...(expiresOn ? { expiresOn } : {}),
        });
        granted += 1;
      } catch (error) {
        failed.push(`${person.name}: ${error instanceof Error ? error.message : 'failed'}`);
      }
    }
    setBusy(false);
    if (granted) onDone(`Comp off granted to ${granted} ${granted === 1 ? 'person' : 'people'}.`);
    if (failed.length) setFailures(failed);
    else onClose();
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>Grant comp off to {whoLabel(people)}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {failures.length > 0 && (
            <Alert severity="warning">
              Not granted:
              {failures.map((line) => (
                <Box key={line} component="span" sx={{ display: 'block', fontSize: 12 }}>
                  {line}
                </Box>
              ))}
            </Alert>
          )}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField
              fullWidth
              type="date"
              label="Day worked"
              value={workedDate}
              onChange={(event) => setWorkedDate(event.target.value)}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: indiaToday() } }}
            />
            <ToggleButtonGroup
              exclusive
              value={days}
              onChange={(_event, value: 0.5 | 1 | null) => value && setDays(value)}
            >
              <ToggleButton value={1}>Full day</ToggleButton>
              <ToggleButton value={0.5}>Half day</ToggleButton>
            </ToggleButtonGroup>
          </Stack>
          <TextField
            type="date"
            label="Use by"
            value={expiresOn}
            onChange={(event) => setExpiresOn(event.target.value)}
            helperText={`Leave empty for the default: ${defaultExpiry} (${expiryDays} days after the day worked)`}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            label="Reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 300 } }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose} disabled={busy}>
          {failures.length ? 'Close' : 'Cancel'}
        </Button>
        <Button
          variant="contained"
          disabled={!ready || busy}
          startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}
          onClick={() => void grant()}
        >
          Grant comp off
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Employment type, probation and joining date for the selected people. */
export function EmploymentDialog({
  open,
  people,
  onClose,
  onDone,
}: {
  open: boolean;
  people: readonly LeavePolicyPerson[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const admin = useLeavePolicyAdministration();
  const single = people.length === 1 ? people[0]! : null;
  const [employmentType, setEmploymentType] = useState<EmploymentType | ''>('');
  const [probationStatus, setProbationStatus] = useState<ProbationStatus | ''>('');
  const [probationEndDate, setProbationEndDate] = useState('');
  const [joiningDate, setJoiningDate] = useState('');

  useEffect(() => {
    if (!open) return;
    setEmploymentType(single?.employmentType ?? '');
    setProbationStatus(single?.probationStatus ?? '');
    setProbationEndDate(single?.probationEndDate ?? '');
    setJoiningDate(single?.joiningDate ?? '');
  }, [open, single]);

  const changes = {
    ...(employmentType ? { employmentType } : {}),
    ...(probationStatus ? { probationStatus } : {}),
    ...(probationStatus === 'on_probation' ? { probationEndDate: probationEndDate || null } : {}),
    ...(joiningDate ? { joiningDate } : {}),
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Employment details — {whoLabel(people)}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {!single && (
            <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
              Only the fields you fill in are changed for everyone selected.
            </Typography>
          )}
          {admin.updateEmployment.error && (
            <Alert severity="error">{admin.updateEmployment.error.message}</Alert>
          )}
          <TextField
            select
            label="Employment type"
            value={employmentType}
            onChange={(event) => setEmploymentType(event.target.value as EmploymentType)}
          >
            {!single && <MenuItem value="">Keep as is</MenuItem>}
            {(['permanent', 'contract'] as const).map((type) => (
              <MenuItem key={type} value={type}>
                {employmentTypeLabels[type]}
              </MenuItem>
            ))}
          </TextField>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField
              select
              fullWidth
              label="Probation"
              value={probationStatus}
              onChange={(event) => setProbationStatus(event.target.value as ProbationStatus)}
            >
              {!single && <MenuItem value="">Keep as is</MenuItem>}
              <MenuItem value="confirmed">Confirmed</MenuItem>
              <MenuItem value="on_probation">On probation</MenuItem>
            </TextField>
            {probationStatus === 'on_probation' && (
              <TextField
                fullWidth
                type="date"
                label="Probation ends"
                value={probationEndDate}
                onChange={(event) => setProbationEndDate(event.target.value)}
                helperText="Confirmed automatically on this date"
                slotProps={{ inputLabel: { shrink: true } }}
              />
            )}
          </Stack>
          <TextField
            type="date"
            label="Joining date"
            value={joiningDate}
            onChange={(event) => setJoiningDate(event.target.value)}
            helperText="Monthly credits start the month after joining (or this month if joined on the 1st)"
            slotProps={{ inputLabel: { shrink: true } }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="contained"
          disabled={Object.keys(changes).length === 0 || admin.updateEmployment.isPending}
          onClick={() =>
            void admin.updateEmployment
              .mutateAsync({ employeeIds: people.map((person) => person.employeeId), ...changes })
              .then(() => {
                onDone(`Employment details updated for ${whoLabel(people)}.`);
                onClose();
              })
              .catch(() => undefined)
          }
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
