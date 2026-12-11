import {
  OvertimeStatusSchema,
  carryForwardStatusLabels,
  formatCompOffDays,
  formatMinutesAsHours,
  overtimeStatusLabels,
  type OvertimeAdminActionResult,
  type OvertimeDayDto,
  type OvertimeListQuery,
  type OvertimeStatus,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { Ban, Check, Download, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';

import { downloadCsv } from '../lib/csv';
import { useOvertimeList } from '../lib/overtime';

type Action = 'grant' | 'adjust' | 'reject';

const statusColor: Record<OvertimeStatus, 'default' | 'info' | 'success' | 'error' | 'warning'> = {
  not_requested: 'warning',
  applied: 'info',
  approved: 'success',
  rejected: 'error',
  granted_by_admin: 'success',
};
const dayKindLabels = { working: 'Working day', day_off: 'Day off', holiday: 'Holiday' } as const;
const dayOptions = [0, 0.5, 1, 1.5, 2, 2.5, 3];

function isoDaysAgo(days: number): string {
  const value = new Date();
  value.setDate(value.getDate() - days);
  return value.toISOString().slice(0, 10);
}

function statusText(day: OvertimeDayDto): string {
  if (day.status === 'approved' && day.autoGranted) return 'Approved (automatic)';
  if (day.status === 'applied' && day.approvalSteps === 2) {
    return `Applied · step ${Math.min(day.currentStep, 2)} of 2`;
  }
  return overtimeStatusLabels[day.status];
}

function compOffText(day: OvertimeDayDto): string {
  if (day.grantedDays !== null) return formatCompOffDays(day.grantedDays);
  if (day.requestedDays !== null) return formatCompOffDays(day.requestedDays);
  return formatCompOffDays(day.earnedDays);
}

function carryText(day: OvertimeDayDto): string {
  if (day.carryMinutes === 0) return '—';
  const label = carryForwardStatusLabels[day.carryStatus];
  return `${formatMinutesAsHours(day.carryMinutes)} · ${label}`;
}

/**
 * Admin Overtime page: every long day for the people in the admin's scope,
 * whether or not the person asked for comp off, with grant / adjust / reject.
 */
export function OvertimePage() {
  const [query, setQuery] = useState<OvertimeListQuery>({
    from: isoDaysAgo(30),
    to: isoDaysAgo(1),
  });
  const overtime = useOvertimeList(query);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<Action | null>(null);
  const [days, setDays] = useState<number | ''>('');
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<OvertimeAdminActionResult | null>(null);
  const [actionError, setActionError] = useState('');

  const items = overtime.items;
  const canManage = overtime.data?.canManage ?? false;
  const canChangeAmount = overtime.data?.adminCanChangeAmount ?? false;
  const selectedItems = items.filter((item) => selected.has(item.id));
  const totals = useMemo(
    () => ({
      earned: items.reduce((total, item) => total + item.earnedDays, 0),
      granted: items.reduce((total, item) => total + (item.grantedDays ?? 0), 0),
      notRequested: items.filter((item) => item.status === 'not_requested').length,
      people: new Set(items.map((item) => item.employeeId)).size,
    }),
    [items],
  );

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const openAction = (next: Action) => {
    setAction(next);
    setDays('');
    setReason('');
    setResult(null);
    setActionError('');
  };

  const run = async () => {
    if (!action) return;
    try {
      const outcome = await overtime.act({
        ids: [...selected],
        action,
        ...(days === '' ? {} : { days }),
        reason,
      });
      setResult(outcome);
      setSelected(new Set());
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not be saved');
    }
  };

  const exportCsv = () =>
    downloadCsv(
      `overtime-${query.from}-to-${query.to}.csv`,
      [
        'Date',
        'Emp ID',
        'Name',
        'Department',
        'Day',
        'Worked (h)',
        'Extra (h)',
        'Comp off by steps (days)',
        'Requested (days)',
        'Granted (days)',
        'Continuous through 07:00',
        'Carry-forward (h)',
        'Carry-forward status',
        'Status',
        'Approver 1',
        'Last note',
      ],
      items.map((item) => [
        item.workDate,
        item.employeeCode,
        item.employeeDisplayName,
        item.departmentName ?? '',
        dayKindLabels[item.dayKind],
        Math.round((item.workedMinutes / 60) * 100) / 100,
        Math.round((item.extraMinutes / 60) * 100) / 100,
        item.earnedDays,
        item.requestedDays ?? '',
        item.grantedDays ?? '',
        item.continuous ? 'Yes' : 'No',
        Math.round((item.carryMinutes / 60) * 100) / 100,
        carryForwardStatusLabels[item.carryStatus],
        statusText(item),
        item.approver1Name ?? '',
        item.decisions.at(-1)?.comment ?? '',
      ]),
    );

  return (
    <Stack spacing={2} data-testid="overtime-page">
      <Card sx={{ boxShadow: 'none', p: 2 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} sx={{ gap: 1.5, flexWrap: 'wrap' }}>
          <TextField
            size="small"
            type="date"
            label="From"
            value={query.from}
            onChange={(event) => setQuery({ ...query, from: event.target.value })}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            size="small"
            type="date"
            label="To"
            value={query.to}
            onChange={(event) => setQuery({ ...query, to: event.target.value })}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            select
            size="small"
            label="Status"
            value={query.status ?? ''}
            onChange={(event) =>
              setQuery({
                ...query,
                status: (event.target.value || undefined) as OvertimeStatus | undefined,
              })
            }
            sx={{ minWidth: 170 }}
          >
            <MenuItem value="">All</MenuItem>
            {OvertimeStatusSchema.options.map((status) => (
              <MenuItem key={status} value={status}>
                {overtimeStatusLabels[status]}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Department"
            value={query.department ?? ''}
            onChange={(event) =>
              setQuery({ ...query, department: event.target.value || undefined })
            }
            sx={{ minWidth: 180 }}
          >
            <MenuItem value="">All</MenuItem>
            {(overtime.data?.departments ?? []).map((name) => (
              <MenuItem key={name} value={name}>
                {name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            label="Person"
            placeholder="Name or Emp ID"
            value={query.search ?? ''}
            onChange={(event) => setQuery({ ...query, search: event.target.value || undefined })}
          />
          <Box sx={{ flex: 1 }} />
          <Button
            color="inherit"
            startIcon={<Download size={15} />}
            disabled={items.length === 0}
            onClick={exportCsv}
          >
            Export to Excel
          </Button>
        </Stack>
        <Typography sx={{ mt: 1.5, fontSize: 12.5, color: 'text.secondary' }}>
          {items.length} long {items.length === 1 ? 'day' : 'days'} · {totals.people}{' '}
          {totals.people === 1 ? 'person' : 'people'} · {formatCompOffDays(totals.earned)} by the
          steps · {formatCompOffDays(totals.granted)} granted · {totals.notRequested} not requested
        </Typography>
      </Card>

      {overtime.error && <Alert severity="error">{overtime.error.message}</Alert>}

      {canManage && selected.size > 0 && (
        <Card sx={{ boxShadow: 'none', p: 1.5 }}>
          <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography sx={{ fontWeight: 700, fontSize: 13.5, mr: 1 }}>
              {selected.size} selected
            </Typography>
            <Button
              variant="contained"
              size="small"
              startIcon={<Check size={14} />}
              onClick={() => openAction('grant')}
            >
              Grant…
            </Button>
            {canChangeAmount && (
              <Button
                size="small"
                variant="outlined"
                startIcon={<SlidersHorizontal size={14} />}
                onClick={() => openAction('adjust')}
              >
                Adjust…
              </Button>
            )}
            <Button
              size="small"
              color="error"
              variant="outlined"
              startIcon={<Ban size={14} />}
              onClick={() => openAction('reject')}
            >
              Reject…
            </Button>
            <Button size="small" color="inherit" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </Stack>
        </Card>
      )}

      <Card sx={{ boxShadow: 'none' }}>
        {overtime.isLoading ? (
          <Box sx={{ p: 4, display: 'grid', placeItems: 'center' }}>
            <CircularProgress size={24} />
          </Box>
        ) : items.length === 0 ? (
          <Typography sx={{ p: 3, color: 'text.secondary' }}>
            No long days in this range. Days still waiting in Catch-up or on a regularisation appear
            once they are settled.
          </Typography>
        ) : (
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {canManage && (
                    <TableCell padding="checkbox">
                      <Checkbox
                        checked={selected.size > 0 && selected.size === items.length}
                        indeterminate={selected.size > 0 && selected.size < items.length}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? new Set(items.map((item) => item.id))
                              : new Set(),
                          )
                        }
                        slotProps={{ input: { 'aria-label': 'Select all' } }}
                      />
                    </TableCell>
                  )}
                  <TableCell>Date</TableCell>
                  <TableCell>Person</TableCell>
                  <TableCell>Department</TableCell>
                  <TableCell align="right">Worked</TableCell>
                  <TableCell align="right">Extra</TableCell>
                  <TableCell>Comp off</TableCell>
                  <TableCell>Carry-forward</TableCell>
                  <TableCell>Status</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {items.map((item) => (
                  <TableRow
                    key={item.id}
                    hover
                    selected={selected.has(item.id)}
                    data-testid={`overtime-row-${item.employeeCode}-${item.workDate}`}
                  >
                    {canManage && (
                      <TableCell padding="checkbox">
                        <Checkbox
                          checked={selected.has(item.id)}
                          onChange={() => toggle(item.id)}
                          slotProps={{
                            input: {
                              'aria-label': `Select ${item.employeeDisplayName} ${item.workDate}`,
                            },
                          }}
                        />
                      </TableCell>
                    )}
                    <TableCell>
                      <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
                        {item.workDate}
                      </Typography>
                      <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                        {dayKindLabels[item.dayKind]}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
                        {item.employeeDisplayName}
                      </Typography>
                      <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                        {item.employeeCode}
                      </Typography>
                    </TableCell>
                    <TableCell>{item.departmentName ?? '—'}</TableCell>
                    <TableCell align="right">{formatMinutesAsHours(item.workedMinutes)}</TableCell>
                    <TableCell align="right">{formatMinutesAsHours(item.extraMinutes)}</TableCell>
                    <TableCell>
                      <Typography sx={{ fontSize: 13 }}>{compOffText(item)}</Typography>
                      {item.grantedDays !== null && item.grantedDays !== item.earnedDays && (
                        <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                          steps: {formatCompOffDays(item.earnedDays)}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell>
                      <Typography sx={{ fontSize: 12.5 }}>{carryText(item)}</Typography>
                      {item.continuous && item.carryMinutes === 0 && (
                        <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                          continuous, nothing left over
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell>
                      <Chip
                        size="small"
                        label={statusText(item)}
                        color={statusColor[item.status]}
                        variant={item.status === 'not_requested' ? 'outlined' : 'filled'}
                        sx={{ fontWeight: 700 }}
                      />
                      {item.decisions.at(-1)?.comment && (
                        <Typography sx={{ fontSize: 11.5, color: 'text.secondary', mt: 0.25 }}>
                          {item.decisions.at(-1)!.comment}
                        </Typography>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Card>

      <Dialog open={action !== null} onClose={() => setAction(null)} fullWidth maxWidth="sm">
        <DialogTitle>
          {action === 'grant'
            ? 'Grant comp off'
            : action === 'adjust'
              ? 'Change granted comp off'
              : 'Reject comp off'}
        </DialogTitle>
        <DialogContent>
          {result ? (
            <Stack spacing={1.5} sx={{ pt: 1 }} data-testid="overtime-action-result">
              <Alert severity={result.updated ? 'success' : 'warning'}>
                {result.updated} {result.updated === 1 ? 'day' : 'days'} updated
                {result.skipped.length ? `, ${result.skipped.length} skipped` : ''}.
              </Alert>
              {result.skipped.map((skip) => (
                <Typography key={skip.id} sx={{ fontSize: 12.5 }}>
                  <b>{skip.label}</b>: {skip.reason}
                </Typography>
              ))}
            </Stack>
          ) : (
            <Stack spacing={2} sx={{ pt: 1 }}>
              <Typography sx={{ fontSize: 13 }}>
                {selectedItems.length} {selectedItems.length === 1 ? 'day' : 'days'} selected.{' '}
                {action === 'grant' &&
                  'Each is credited to the person’s comp-off balance with the usual expiry, and any request waiting with approvers is closed.'}
                {action === 'adjust' &&
                  'The difference is added to or taken from the person’s balance.'}
                {action === 'reject' &&
                  'Days already granted are skipped; change those with Adjust.'}
              </Typography>
              {action !== 'reject' && (
                <TextField
                  select
                  size="small"
                  label="Comp off"
                  value={days}
                  required={action === 'adjust'}
                  disabled={!canChangeAmount}
                  helperText={
                    canChangeAmount
                      ? action === 'grant'
                        ? 'Leave empty to use what each day earned (or what was requested).'
                        : undefined
                      : 'Changing the amount is turned off in Overtime settings.'
                  }
                  onChange={(event) =>
                    setDays(event.target.value === '' ? '' : Number(event.target.value))
                  }
                  slotProps={{ htmlInput: { 'data-testid': 'overtime-days' } }}
                >
                  {action === 'grant' && <MenuItem value="">As earned</MenuItem>}
                  {dayOptions
                    .filter((value) => action === 'adjust' || value > 0)
                    .map((value) => (
                      <MenuItem key={value} value={value}>
                        {value === 0 ? 'None (take it back)' : formatCompOffDays(value)}
                      </MenuItem>
                    ))}
                </TextField>
              )}
              <TextField
                size="small"
                label={action === 'reject' ? 'Reason (required)' : 'Note (optional)'}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                multiline
                minRows={2}
              />
              {actionError && <Alert severity="error">{actionError}</Alert>}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setAction(null)}>
            {result ? 'Close' : 'Cancel'}
          </Button>
          {!result && (
            <Button
              variant="contained"
              color={action === 'reject' ? 'error' : 'primary'}
              disabled={
                overtime.isActing ||
                (action === 'reject' && reason.trim().length < 3) ||
                (action === 'adjust' && days === '')
              }
              onClick={() => void run()}
            >
              {action === 'grant' ? 'Grant' : action === 'adjust' ? 'Change' : 'Reject'}
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
