import {
  approverSourceLabels,
  type EmployeeDirectoryItemDto,
  type EmployeeReferenceDto,
  type UpdateApproversRequest,
  type UpdateApproversResult,
} from '@gnomon/shared';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Lock } from 'lucide-react';
import { useMemo, useState } from 'react';

type Person = EmployeeDirectoryItemDto;

const sourceTitles = {
  department: 'From the department (Departments & approvers)',
  users_csv: 'From the users CSV',
  manual: 'Set by hand on the People page',
} as const;

/** Approver name with a Dept / CSV / Manual tag and a lock when kept as it is. */
export function ApproverCell({ person, which }: { person: Person; which: 1 | 2 }) {
  const approvers = person.approvers;
  if (!approvers) return null;
  const names =
    which === 1
      ? approvers.approver1
        ? [approvers.approver1.displayName]
        : []
      : approvers.approver2.map((approver) => approver.displayName);
  if (names.length === 0) {
    return (
      <Typography sx={{ fontSize: 12.5, color: 'text.disabled' }}>
        {which === 1 ? 'Not set' : '—'}
      </Typography>
    );
  }
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, minWidth: 0 }}>
      <Typography noWrap sx={{ fontSize: 12.5, minWidth: 0 }} title={names.join(', ')}>
        {names.join(', ')}
      </Typography>
      <Tooltip title={sourceTitles[approvers.source]}>
        <Chip
          size="small"
          variant="outlined"
          label={approverSourceLabels[approvers.source]}
          color={approvers.source === 'department' ? 'default' : 'primary'}
          sx={{ height: 18, fontSize: 10.5, flexShrink: 0 }}
        />
      </Tooltip>
      {approvers.locked && (
        <Tooltip title="Kept as it is: users CSV imports will not change these approvers">
          <Box component="span" sx={{ display: 'inline-flex', flexShrink: 0 }}>
            <Lock size={13} aria-label="Kept as it is" />
          </Box>
        </Tooltip>
      )}
    </Stack>
  );
}

type Choice = 'set' | 'reset' | 'lock' | 'unlock';

/** People page: approvers for the ticked people. */
export function ApproversDialog({
  open,
  people,
  candidates,
  busy,
  onCancel,
  onApply,
}: {
  open: boolean;
  people: Person[];
  candidates: Person[];
  busy: boolean;
  onCancel: () => void;
  onApply: (input: UpdateApproversRequest) => Promise<UpdateApproversResult>;
}) {
  const [choice, setChoice] = useState<Choice>('set');
  const [approver1, setApprover1] = useState<EmployeeReferenceDto | null>(null);
  const [approver2, setApprover2] = useState<EmployeeReferenceDto[]>([]);
  const [lock, setLock] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<UpdateApproversResult | null>(null);
  const options = useMemo(
    () =>
      candidates
        .filter((person) => person.status === 'active')
        .map((person) => ({
          id: person.id,
          employeeCode: person.employeeCode,
          displayName: person.displayName,
        })),
    [candidates],
  );
  const kept = people.filter((person) => person.approvers?.locked).length;

  const close = () => {
    setResult(null);
    setError('');
    onCancel();
  };
  const apply = async () => {
    setError('');
    try {
      setResult(
        await onApply({
          employeeIds: people.map((person) => person.id),
          action: choice,
          approver1EmployeeId: choice === 'set' ? (approver1?.id ?? null) : null,
          approver2EmployeeIds: choice === 'set' ? approver2.map((approver) => approver.id) : [],
          lock: choice === 'set' && lock,
        }),
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change the approvers');
    }
  };

  const label = (option: EmployeeReferenceDto) => `${option.displayName} (${option.employeeCode})`;

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>Approvers for {people.length} people</DialogTitle>
      <DialogContent>
        {result ? (
          <Stack spacing={1.5} sx={{ pt: 1 }}>
            <Alert severity="success">Updated {result.updated} people.</Alert>
            {result.skipped.length > 0 && (
              <Alert severity="warning">
                Not changed:{' '}
                {result.skipped.map((item) => `${item.name} (${item.reason})`).join('; ')}
              </Alert>
            )}
          </Stack>
        ) : (
          <Stack spacing={2} sx={{ pt: 1 }}>
            {error && <Alert severity="error">{error}</Alert>}
            <RadioGroup
              value={choice}
              onChange={(event) => setChoice(event.target.value as Choice)}
            >
              <FormControlLabel value="set" control={<Radio />} label="Set approvers by hand" />
              <FormControlLabel
                value="reset"
                control={<Radio />}
                label="Back to the department's approvers"
              />
              <FormControlLabel
                value="lock"
                control={<Radio />}
                label="Keep as it is (users CSV imports will not change them)"
              />
              <FormControlLabel value="unlock" control={<Radio />} label="Stop keeping as it is" />
            </RadioGroup>
            {choice === 'set' && (
              <Stack spacing={1.5}>
                <Autocomplete
                  options={options}
                  value={approver1}
                  onChange={(_event, value) => setApprover1(value)}
                  getOptionLabel={label}
                  isOptionEqualToValue={(option, value) => option.id === value.id}
                  renderInput={(params) => (
                    <TextField {...params} label="Approver 1" size="small" />
                  )}
                />
                <Autocomplete
                  multiple
                  options={options}
                  value={approver2}
                  onChange={(_event, value) => setApprover2(value)}
                  getOptionLabel={label}
                  isOptionEqualToValue={(option, value) => option.id === value.id}
                  filterSelectedOptions
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label="Approver 2 pool (optional)"
                      size="small"
                      helperText="Leave empty to use the department's Approver 2 pool, if it has one."
                    />
                  )}
                />
                <FormControlLabel
                  control={
                    <Checkbox checked={lock} onChange={(event) => setLock(event.target.checked)} />
                  }
                  label="Also keep as it is"
                />
                <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                  Approver 1 also becomes their reporting manager. Changing the department's
                  approvers later does not change people set here.
                </Typography>
              </Stack>
            )}
            {choice === 'reset' && kept > 0 && (
              <Alert severity="info">
                {kept} of them are kept as they are; going back to the department also stops keeping
                them.
              </Alert>
            )}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>{result ? 'Close' : 'Cancel'}</Button>
        {!result && (
          <Button
            variant="contained"
            disabled={busy || (choice === 'set' && !approver1)}
            onClick={() => void apply()}
          >
            Apply to {people.length}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
