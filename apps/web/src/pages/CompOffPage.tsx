import {
  carryForwardStatusLabels,
  formatCompOffDays,
  formatMinutesAsHours,
  type OvertimeDayDto,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  Drawer,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { ChevronRight, Hourglass, Send, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { CatchUpBanner } from '../components/CatchUpBanner';
import {
  DataTable,
  type DataTableColumn,
  type SortDirection,
} from '../components/data-view/DataTable';
import { FilterBar } from '../components/data-view/FilterBar';
import { PageHeader } from '../components/data-view/PageHeader';
import { PageTabs, type PageTab } from '../components/data-view/PageTabs';
import { useMyLeaves } from '../lib/leaves';
import { useMyCompOffYear } from '../lib/overtime';
import { currentIndiaWorkDate } from '../lib/timesheets';
import { parseEnumValue, parseShortSearch, useUrlQueryState } from '../lib/url-query-state';

type CompOffTab = 'all' | 'ready' | 'waiting' | 'granted' | 'rejected';
type DayKindFilter = 'all' | OvertimeDayDto['dayKind'];
type CompOffSortKey = 'date' | 'worked' | 'days' | 'status';

const tabsOrder = ['all', 'ready', 'waiting', 'granted', 'rejected'] as const;
const dayKinds = ['all', 'working', 'day_off', 'holiday'] as const;
const sortKeys = ['date', 'worked', 'days', 'status'] as const;
const sortDirections = ['asc', 'desc'] as const;
const pageSizes = [10, 25, 50, 100] as const;

const dayKindLabels: Record<OvertimeDayDto['dayKind'], string> = {
  working: 'Working day',
  day_off: 'Day off',
  holiday: 'Holiday',
};

function longDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Which tab a day belongs to. Days that earn nothing (carry-forward only) count as "all" only. */
function tabOf(day: OvertimeDayDto): CompOffTab | null {
  if (day.earnedDays <= 0) return null;
  if (day.status === 'not_requested') return 'ready';
  if (day.status === 'applied') return 'waiting';
  if (day.status === 'rejected') return 'rejected';
  return 'granted';
}

function statusText(day: OvertimeDayDto): string {
  if (day.earnedDays <= 0) return 'Carry-forward only';
  if (day.status === 'not_requested') return 'Not sent yet';
  if (day.status === 'applied') {
    return day.approvalSteps === 2 && day.currentStep === 2
      ? 'Waiting for Approver 2'
      : 'Waiting for approval';
  }
  if (day.status === 'rejected') return 'Rejected';
  if (day.status === 'granted_by_admin') return 'Granted by admin';
  return day.autoGranted ? 'Granted' : 'Approved';
}

function statusColor(day: OvertimeDayDto): 'warning' | 'info' | 'success' | 'error' | 'default' {
  const tab = tabOf(day);
  if (tab === 'ready') return 'warning';
  if (tab === 'waiting') return 'info';
  if (tab === 'granted') return 'success';
  if (tab === 'rejected') return 'error';
  return 'default';
}

/** Comp off shown for a day: what was granted, else what was asked, else what it earns. */
function daysOf(day: OvertimeDayDto): number {
  return day.grantedDays ?? day.requestedDays ?? day.earnedDays;
}

function parseYear(value: string): number | null {
  const year = Number(value);
  return Number.isInteger(year) && year >= 2000 && year <= 2200 ? year : null;
}

function parsePage(value: string): number | null {
  const page = Number(value);
  return Number.isInteger(page) && page >= 1 ? page : null;
}

function parsePageSize(value: string): number | null {
  const size = Number(value);
  return pageSizes.includes(size as (typeof pageSizes)[number]) ? size : null;
}

function parseDate(value: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function compare(left: OvertimeDayDto, right: OvertimeDayDto, key: CompOffSortKey): number {
  if (key === 'worked') return left.workedMinutes - right.workedMinutes;
  if (key === 'days') return daysOf(left) - daysOf(right);
  if (key === 'status') return statusText(left).localeCompare(statusText(right));
  return left.workDate.localeCompare(right.workDate);
}

/**
 * Comp off for the employee: every long day of a year, what it earned, where
 * each request stands and when granted comp off must be used. Days inside the
 * Catch-up window can be requested here too.
 */
export function CompOffPage({ onOpenCatchUp }: { onOpenCatchUp?: () => void } = {}) {
  const today = currentIndiaWorkDate();
  const currentYear = Number(today.slice(0, 4));
  const [year, setYear] = useUrlQueryState('year', currentYear, parseYear);
  const [tab, setTab] = useUrlQueryState<CompOffTab>('tab', 'all', (value) =>
    parseEnumValue(value, tabsOrder),
  );
  const [search, setSearch] = useUrlQueryState('q', '', parseShortSearch);
  const [kind, setKind] = useUrlQueryState<DayKindFilter>('kind', 'all', (value) =>
    parseEnumValue(value, dayKinds),
  );
  const [sortKey, setSortKey] = useUrlQueryState<CompOffSortKey>('sort', 'date', (value) =>
    parseEnumValue(value, sortKeys),
  );
  const [sortDirection, setSortDirection] = useUrlQueryState<SortDirection>(
    'order',
    'desc',
    (value) => parseEnumValue(value, sortDirections),
  );
  const [pageNumber, setPageNumber] = useUrlQueryState('page', 1, parsePage);
  const [rowsPerPage, setRowsPerPage] = useUrlQueryState('size', 25, parsePageSize);
  const [selectedDate, setSelectedDate] = useUrlQueryState('day', '', parseDate);
  const [message, setMessage] = useState('');

  const compOff = useMyCompOffYear(year, today);
  const leaves = useMyLeaves(year);
  const balance = leaves.balances.find((item) => item.leaveType === 'comp_off');
  // Use-by dates come from the comp off credits in the leave ledger.
  const useBy = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of leaves.history) {
      if (entry.kind === 'comp_off_grant' && entry.workedDate && entry.expiresOn) {
        map.set(entry.workedDate, entry.expiresOn);
      }
    }
    return map;
  }, [leaves.history]);
  const windowFrom = compOff.data?.requestWindow.from ?? '';
  const windowTo = compOff.data?.requestWindow.to ?? '';
  const canSendFor = (day: OvertimeDayDto) =>
    Boolean(windowFrom) && day.workDate >= windowFrom && day.workDate <= windowTo;
  const selected = compOff.items.find((day) => day.workDate === selectedDate) ?? null;

  useEffect(() => {
    if (selectedDate && !selected && !compOff.isLoading) setSelectedDate('');
  }, [compOff.isLoading, selected, selectedDate, setSelectedDate]);

  const counts = useMemo(() => {
    const result = { ready: 0, waiting: 0, granted: 0, rejected: 0 };
    for (const day of compOff.items) {
      const key = tabOf(day);
      if (key && key !== 'all') result[key] += 1;
    }
    return result;
  }, [compOff.items]);
  const totals = useMemo(() => {
    let earned = 0;
    let waiting = 0;
    let ready = 0;
    for (const day of compOff.items) {
      const key = tabOf(day);
      if (key === 'granted') earned += day.grantedDays ?? 0;
      if (key === 'waiting') waiting += daysOf(day);
      if (key === 'ready' && day.workDate >= windowFrom && day.workDate <= windowTo) {
        ready += day.earnedDays;
      }
    }
    return { earned, waiting, ready };
  }, [compOff.items, windowFrom, windowTo]);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const direction = sortDirection === 'asc' ? 1 : -1;
    return compOff.items
      .filter((day) => tab === 'all' || tabOf(day) === tab)
      .filter((day) => kind === 'all' || day.dayKind === kind)
      .filter(
        (day) =>
          !term ||
          day.workDate.includes(term) ||
          longDate(day.workDate).toLowerCase().includes(term) ||
          statusText(day).toLowerCase().includes(term) ||
          day.reason.toLowerCase().includes(term) ||
          (day.approver1Name ?? '').toLowerCase().includes(term),
      )
      .slice()
      .sort(
        (left, right) =>
          compare(left, right, sortKey) * direction || left.workDate.localeCompare(right.workDate),
      );
  }, [compOff.items, kind, search, sortDirection, sortKey, tab]);

  useEffect(() => {
    const lastPage = Math.max(1, Math.ceil(rows.length / rowsPerPage));
    if (pageNumber > lastPage) setPageNumber(lastPage);
  }, [pageNumber, rows.length, rowsPerPage, setPageNumber]);

  const tabs = useMemo<ReadonlyArray<PageTab<CompOffTab>>>(
    () => [
      { value: 'all', label: 'All', count: compOff.items.length },
      { value: 'ready', label: 'Not sent yet', count: counts.ready },
      { value: 'waiting', label: 'Waiting', count: counts.waiting },
      { value: 'granted', label: 'Approved', count: counts.granted },
      { value: 'rejected', label: 'Rejected', count: counts.rejected },
    ],
    [compOff.items.length, counts],
  );

  const updateSort = (key: CompOffSortKey) => {
    if (sortKey === key) setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    else {
      setSortKey(key);
      setSortDirection(key === 'date' ? 'desc' : 'asc');
    }
    setPageNumber(1);
  };

  const clearFilters = () => {
    setSearch('');
    setKind('all');
    setTab('all');
    setYear(currentYear);
    setPageNumber(1);
  };

  const run = async (work: () => Promise<string>) => {
    setMessage('');
    try {
      setMessage(await work());
    } catch {
      // The error is shown from the hook.
    }
  };

  const request = (day: OvertimeDayDto) =>
    void run(async () => {
      const result = await compOff.requestCompOff(day.workDate);
      const sent = compOff.data?.requireApproval
        ? `Comp off for ${longDate(day.workDate)} sent to your approver`
        : `Comp off for ${longDate(day.workDate)} added to your balance`;
      return result.carrySent
        ? `${sent}, and the carry-forward sent for regularisation.`
        : `${sent}.`;
    });
  const sendCarry = (day: OvertimeDayDto) =>
    void run(async () => {
      await compOff.sendCarry(day.workDate);
      return `Carry-forward from ${longDate(day.workDate)} sent for regularisation.`;
    });

  const columns: ReadonlyArray<DataTableColumn<OvertimeDayDto, CompOffSortKey>> = [
    {
      id: 'date',
      label: 'Day worked',
      sortKey: 'date',
      minWidth: 150,
      render: (day) => (
        <Box sx={{ minWidth: 0 }}>
          <Typography noWrap sx={{ fontSize: 12.5, fontWeight: 800 }}>
            {longDate(day.workDate)}
          </Typography>
          <Typography sx={{ color: 'text.secondary', fontSize: 11.5 }}>
            {dayKindLabels[day.dayKind]}
          </Typography>
        </Box>
      ),
    },
    {
      id: 'worked',
      label: 'Worked',
      sortKey: 'worked',
      align: 'right',
      width: 120,
      render: (day) => (
        <Box>
          <Typography sx={{ fontSize: 12.5, fontWeight: 700 }}>
            {formatMinutesAsHours(day.workedMinutes)}
          </Typography>
          <Typography sx={{ color: 'text.secondary', fontSize: 11.5 }}>
            +{formatMinutesAsHours(day.extraMinutes)}
          </Typography>
        </Box>
      ),
    },
    {
      id: 'days',
      label: 'Comp off',
      sortKey: 'days',
      width: 120,
      render: (day) =>
        day.earnedDays > 0 ? (
          <Box>
            <Typography sx={{ fontSize: 12.5, fontWeight: 800 }}>
              {formatCompOffDays(daysOf(day))}
            </Typography>
            {day.grantedDays !== null && day.grantedDays !== day.earnedDays && (
              <Typography sx={{ color: 'text.secondary', fontSize: 11.5 }}>
                earned {formatCompOffDays(day.earnedDays)}
              </Typography>
            )}
          </Box>
        ) : (
          '—'
        ),
    },
    {
      id: 'carry',
      label: 'Carry-forward',
      hideBelow: 'md',
      minWidth: 150,
      render: (day) =>
        day.carryMinutes > 0 ? (
          <Box>
            <Typography sx={{ fontSize: 12.5, fontWeight: 700 }}>
              {formatMinutesAsHours(day.carryMinutes)}
            </Typography>
            <Typography sx={{ color: 'text.secondary', fontSize: 11.5 }}>
              {carryForwardStatusLabels[day.carryStatus]}
            </Typography>
          </Box>
        ) : (
          '—'
        ),
    },
    {
      id: 'status',
      label: 'Status',
      sortKey: 'status',
      hideBelow: 'sm',
      width: 180,
      render: (day) => (
        <Chip
          size="small"
          variant="outlined"
          color={statusColor(day)}
          label={statusText(day)}
          sx={{ fontWeight: 700 }}
        />
      ),
    },
    {
      id: 'useBy',
      label: 'Use by',
      hideBelow: 'md',
      width: 130,
      render: (day) => {
        const date = useBy.get(day.workDate);
        if (!date) return '—';
        return (
          <Typography
            sx={{ fontSize: 12.5, color: date < today ? 'text.secondary' : 'text.primary' }}
          >
            {longDate(date)}
            {date < today ? ' (passed)' : ''}
          </Typography>
        );
      },
    },
    {
      id: 'actions',
      label: 'Actions',
      align: 'right',
      width: 170,
      render: (day) => (
        <Stack direction="row" sx={{ justifyContent: 'flex-end', gap: 0.5, alignItems: 'center' }}>
          {compOff.canRequest &&
            day.status === 'not_requested' &&
            day.earnedDays > 0 &&
            canSendFor(day) && (
              <Button
                size="small"
                variant="contained"
                startIcon={<Send size={13} />}
                disabled={compOff.isUpdating}
                onClick={(event) => {
                  event.stopPropagation();
                  request(day);
                }}
              >
                Request
              </Button>
            )}
          <Tooltip title="View details">
            <IconButton
              size="small"
              aria-label={`View ${day.workDate} comp off`}
              onClick={(event) => {
                event.stopPropagation();
                setSelectedDate(day.workDate);
              }}
            >
              <ChevronRight size={16} />
            </IconButton>
          </Tooltip>
        </Stack>
      ),
    },
  ];

  const tiles: Array<[string, string, string]> = [
    [
      'Comp off balance',
      balance?.availableDays === null || balance?.availableDays === undefined
        ? '—'
        : `${balance.availableDays} available`,
      balance && balance.pendingDays > 0
        ? `${balance.pendingDays} booked as leave, waiting`
        : 'Book it from Leave',
    ],
    [
      `Approved in ${year}`,
      formatCompOffDays(totals.earned).replace('none', '0 days'),
      `${counts.granted} ${counts.granted === 1 ? 'day' : 'days'} worked`,
    ],
    [
      'Waiting for approval',
      formatCompOffDays(totals.waiting).replace('none', '0 days'),
      `${counts.waiting} ${counts.waiting === 1 ? 'request' : 'requests'}`,
    ],
    [
      'Ready to request',
      formatCompOffDays(totals.ready).replace('none', '0 days'),
      'From last month and this month',
    ],
  ];

  return (
    <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 1440, mx: 'auto' }}>
      <PageHeader
        eyebrow="EXTRA HOURS"
        title="Comp off"
        meta={`${compOff.items.length} long ${compOff.items.length === 1 ? 'day' : 'days'} in ${year} · normal day ${compOff.data?.normalDayHours ?? 9} h`}
      />

      <CatchUpBanner onOpen={onOpenCatchUp} />
      {compOff.error && !selected && <Alert severity="error">{compOff.error.message}</Alert>}
      {message && (
        <Alert severity="success" onClose={() => setMessage('')}>
          {message}
        </Alert>
      )}

      <Box
        aria-label="Comp off summary"
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, 1fr)' },
          gap: 1.5,
        }}
      >
        {tiles.map(([label, value, hint]) => (
          <Box
            key={label}
            sx={{
              position: 'relative',
              minWidth: 0,
              p: { xs: 1.5, sm: 1.8 },
              overflow: 'hidden',
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: '18px',
              bgcolor: 'var(--g-base)',
              boxShadow: 'var(--g-raised)',
              '&::after': {
                content: '""',
                position: 'absolute',
                width: 54,
                height: 54,
                right: -25,
                top: -24,
                borderRadius: '50%',
                bgcolor: 'var(--g-accent-soft)',
              },
            }}
          >
            <Typography noWrap sx={{ color: 'primary.dark', fontSize: 11.5, fontWeight: 750 }}>
              {label}
            </Typography>
            <Typography sx={{ mt: 0.45, fontSize: { xs: 14, sm: 16 }, fontWeight: 850 }}>
              {value}
            </Typography>
            <Typography sx={{ mt: 0.2, color: 'text.secondary', fontSize: 10.5 }}>
              {hint}
            </Typography>
          </Box>
        ))}
      </Box>

      <Box>
        <PageTabs
          value={tab}
          tabs={tabs}
          onChange={(value) => {
            setTab(value);
            setPageNumber(1);
          }}
          ariaLabel="Comp off status"
        />
        <FilterBar
          search={search}
          onSearchChange={(value) => {
            setSearch(value);
            setPageNumber(1);
          }}
          searchLabel="Search comp off"
          resultCount={rows.length}
          resultLabel={rows.length === 1 ? 'day' : 'days'}
          hasActiveFilters={
            Boolean(search) || kind !== 'all' || tab !== 'all' || year !== currentYear
          }
          onClear={clearFilters}
        >
          <TextField
            size="small"
            type="number"
            label="Year"
            value={year}
            onChange={(event) => {
              const next = Number(event.target.value);
              if (next >= 2000 && next <= 2200) {
                setYear(next);
                setPageNumber(1);
              }
            }}
            sx={{ width: { xs: '100%', md: 110 } }}
          />
          <FormControl size="small" sx={{ minWidth: { xs: '100%', md: 170 } }}>
            <InputLabel id="comp-off-kind-label">Day</InputLabel>
            <Select
              labelId="comp-off-kind-label"
              label="Day"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as DayKindFilter);
                setPageNumber(1);
              }}
            >
              <MenuItem value="all">All days</MenuItem>
              <MenuItem value="working">Working days</MenuItem>
              <MenuItem value="day_off">Days off</MenuItem>
              <MenuItem value="holiday">Holidays</MenuItem>
            </Select>
          </FormControl>
        </FilterBar>
      </Box>

      <DataTable
        ariaLabel="Comp off days"
        rows={rows}
        columns={columns}
        getRowId={(day) => day.id}
        sortKey={sortKey}
        sortDirection={sortDirection}
        onSort={updateSort}
        page={pageNumber - 1}
        rowsPerPage={rowsPerPage}
        onPageChange={(page) => setPageNumber(page + 1)}
        onRowsPerPageChange={(size) => {
          setRowsPerPage(size);
          setPageNumber(1);
        }}
        onRowClick={(day) => setSelectedDate(day.workDate)}
        isLoading={compOff.isLoading}
        emptyTitle={compOff.items.length ? 'No days match this view' : `No long days in ${year}`}
        emptyMessage={
          compOff.items.length
            ? 'Change or clear the status, day, year or search filters.'
            : `Days of ${(compOff.data?.normalDayHours ?? 9) + 5} hours or more appear here once the day is over.`
        }
      />

      <CompOffDrawer
        day={selected}
        useBy={selected ? (useBy.get(selected.workDate) ?? null) : null}
        today={today}
        canRequest={
          Boolean(selected) &&
          compOff.canRequest &&
          selected!.status === 'not_requested' &&
          selected!.earnedDays > 0 &&
          canSendFor(selected!)
        }
        canSendCarry={
          Boolean(selected) &&
          compOff.canSendCarry &&
          selected!.carryStatus === 'available' &&
          !(compOff.canRequest && selected!.status === 'not_requested' && selected!.earnedDays > 0)
        }
        isUpdating={compOff.isUpdating}
        error={selected ? compOff.error?.message : undefined}
        onRequest={request}
        onSendCarry={sendCarry}
        onClose={() => setSelectedDate('')}
      />
    </Stack>
  );
}

function CompOffDrawer({
  day,
  useBy,
  today,
  canRequest,
  canSendCarry,
  isUpdating,
  error,
  onRequest,
  onSendCarry,
  onClose,
}: {
  day: OvertimeDayDto | null;
  useBy: string | null;
  today: string;
  canRequest: boolean;
  canSendCarry: boolean;
  isUpdating: boolean;
  error?: string;
  onRequest: (day: OvertimeDayDto) => void;
  onSendCarry: (day: OvertimeDayDto) => void;
  onClose: () => void;
}) {
  const approvers = day
    ? [
        day.approver1Name ? `Approver 1: ${day.approver1Name}` : null,
        day.approvalSteps === 2 && day.approver2Names.length
          ? `Approver 2: ${day.approver2Names.join(', ')}`
          : null,
      ].filter(Boolean)
    : [];
  return (
    <Drawer
      anchor="right"
      open={Boolean(day)}
      onClose={isUpdating ? undefined : onClose}
      slotProps={{ paper: { sx: { width: { xs: '100%', sm: 520 }, maxWidth: '100vw' } } }}
    >
      <Stack sx={{ height: '100%' }} data-testid="comp-off-drawer">
        <Stack direction="row" sx={{ minHeight: 72, px: 2.5, alignItems: 'center', gap: 1.25 }}>
          <Hourglass size={19} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography sx={{ fontSize: 17, fontWeight: 850 }}>Comp off</Typography>
            <Typography noWrap sx={{ color: 'text.secondary', fontSize: 11 }}>
              {day ? `${longDate(day.workDate)} · ${statusText(day)}` : ''}
            </Typography>
          </Box>
          <Tooltip title="Close comp off details">
            <IconButton aria-label="Close comp off details" onClick={onClose} disabled={isUpdating}>
              <X size={19} />
            </IconButton>
          </Tooltip>
        </Stack>
        <Divider />
        {day && (
          <Stack spacing={2.5} sx={{ flex: 1, overflowY: 'auto', p: 2.5 }}>
            {error && <Alert severity="error">{error}</Alert>}
            <DetailGrid
              values={[
                ['Day worked', longDate(day.workDate)],
                ['Day', dayKindLabels[day.dayKind]],
                ['Worked', formatMinutesAsHours(day.workedMinutes)],
                ['Over the normal day', formatMinutesAsHours(day.extraMinutes)],
                ['Comp off earned', formatCompOffDays(day.earnedDays)],
                [
                  'Comp off granted',
                  day.grantedDays === null ? '—' : formatCompOffDays(day.grantedDays),
                ],
                ['Status', statusText(day)],
                ['Use by', useBy ? `${longDate(useBy)}${useBy < today ? ' (passed)' : ''}` : '—'],
              ]}
            />
            {day.continuous && (
              <Detail
                label="Worked through 07:00"
                value={
                  day.carryMinutes > 0
                    ? `Carry-forward ${formatMinutesAsHours(day.carryMinutes)} to ${longDate(day.carryDate)}` +
                      (day.nextDayMinutes !== null && day.carryUseMinutes > 0
                        ? `: ${formatMinutesAsHours(day.nextDayMinutes)} worked + ${formatMinutesAsHours(day.carryUseMinutes)}`
                        : '') +
                      ` · ${carryForwardStatusLabels[day.carryStatus]}`
                    : 'Continued into the next day; nothing left over to carry.'
                }
              />
            )}
            {day.requestedAt && (
              <Detail
                label="Requested"
                value={`${new Date(day.requestedAt).toLocaleString()}${approvers.length ? ` · ${approvers.join(' · ')}` : ''}`}
              />
            )}
            {day.reason && <Detail label="Reason" value={day.reason} />}
            {day.status === 'not_requested' && day.earnedDays > 0 && !canRequest && (
              <Alert severity="info">
                Comp off can be requested from the start of last month up to yesterday. For an older
                day, ask your manager or HR.
              </Alert>
            )}
            {day.decisions.length > 0 && (
              <Box sx={{ pt: 2, borderTop: '1px solid', borderColor: 'divider' }}>
                <Typography sx={{ mb: 1, fontSize: 12.5, fontWeight: 800 }}>
                  Decision history
                </Typography>
                <Stack spacing={1.25}>
                  {day.decisions.map((decision) => (
                    <Box key={`${decision.step}-${decision.decidedAt}`}>
                      <Typography sx={{ fontSize: 11.5, fontWeight: 750 }}>
                        {decision.step > 0 ? `Step ${decision.step} ` : ''}
                        {decision.decision}
                        {decision.days !== null
                          ? ` (${formatCompOffDays(decision.days)})`
                          : ''} by {decision.actorDisplayName} ·{' '}
                        {new Date(decision.decidedAt).toLocaleDateString()}
                      </Typography>
                      <Typography sx={{ color: 'text.secondary', fontSize: 10.75 }}>
                        {decision.comment || 'No comment.'}
                      </Typography>
                    </Box>
                  ))}
                </Stack>
              </Box>
            )}
          </Stack>
        )}
        {day && (canRequest || canSendCarry) && (
          <>
            <Divider />
            <Box sx={{ p: 2 }}>
              <Button
                fullWidth
                variant="contained"
                startIcon={<Send size={16} />}
                disabled={isUpdating}
                onClick={() => (canRequest ? onRequest(day) : onSendCarry(day))}
              >
                {canRequest
                  ? day.carryStatus === 'available'
                    ? 'Send comp off & carry-forward'
                    : 'Request comp off'
                  : 'Send carry-forward'}
              </Button>
            </Box>
          </>
        )}
      </Stack>
    </Drawer>
  );
}

function DetailGrid({ values }: { values: Array<[string, string]> }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 2 }}>
      {values.map(([label, value]) => (
        <Detail key={label} label={label} value={value} />
      ))}
    </Box>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography sx={{ color: 'text.secondary', fontSize: 11.5 }}>{label}</Typography>
      <Typography sx={{ mt: 0.25, fontSize: 12.5, fontWeight: 700, overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
    </Box>
  );
}
