import {
  leaveLedgerKindLabels,
  type CreditedLeaveType,
  type LeaveLedgerEntryDto,
  type LeaveLedgerKind,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  CircularProgress,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Download, Search } from 'lucide-react';
import { useMemo, useState } from 'react';

import { DataGrid, type DataGridColumn, type GridSortRule } from '../data-view/DataGrid';
import { MultiSelectFilter } from '../data-view/MultiSelectFilter';
import { downloadCsv } from '../../lib/csv';
import { useLeaveLedger } from '../../lib/leave-policy';
import { creditedTypeNames } from './LeaveActionDialogs';
import { formatDays, nextSort, sortRows, toggleInSet } from './grid-tools';

type SortKey = 'when' | 'person' | 'kind' | 'type' | 'days' | 'by' | 'reason';
type GroupBy = 'none' | 'person' | 'kind' | 'type' | 'month';

const groupLabels: Record<GroupBy, string> = {
  none: 'No grouping',
  person: 'Person',
  kind: 'Change',
  type: 'Leave type',
  month: 'Month',
};

function value(entry: LeaveLedgerEntryDto, key: SortKey): string | number | null {
  switch (key) {
    case 'when':
      return entry.createdAt;
    case 'person':
      return entry.employeeName ?? entry.employeeId;
    case 'kind':
      return leaveLedgerKindLabels[entry.kind];
    case 'type':
      return creditedTypeNames[entry.leaveType];
    case 'days':
      return entry.days;
    case 'by':
      return entry.createdByName ?? 'Automatic';
    case 'reason':
      return entry.reason;
  }
}

function groupFor(entry: LeaveLedgerEntryDto, groupBy: GroupBy) {
  switch (groupBy) {
    case 'person':
      return {
        key: entry.employeeId,
        label: entry.employeeName ?? entry.employeeId,
        secondary: entry.employeeCode,
      };
    case 'kind':
      return { key: entry.kind, label: leaveLedgerKindLabels[entry.kind] };
    case 'type':
      return { key: entry.leaveType, label: creditedTypeNames[entry.leaveType] };
    case 'month': {
      const month = entry.createdAt.slice(0, 7);
      return {
        key: month,
        label: new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(
          new Date(entry.createdAt),
        ),
      };
    }
    default:
      return { key: '', label: '' };
  }
}

/** Every credit, grant, carry forward, lapse and expiry for the year. */
export function LedgerHistoryTab({ year }: { year: number }) {
  const ledger = useLeaveLedger({ year, limit: 2000 });
  const entries = useMemo(() => ledger.data ?? [], [ledger.data]);
  const [search, setSearch] = useState('');
  const [kinds, setKinds] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState<GroupBy>('none');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<GridSortRule<SortKey>[]>([{ key: 'when', direction: 'desc' }]);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(50);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = entries.filter(
      (entry) =>
        (!term ||
          [entry.employeeName, entry.employeeCode, entry.reason, entry.createdByName]
            .filter(Boolean)
            .some((text) => text!.toLowerCase().includes(term))) &&
        (!kinds.length || kinds.includes(entry.kind)) &&
        (!types.length || types.includes(entry.leaveType)),
    );
    const groupSort: GridSortRule<SortKey>[] =
      groupBy === 'person'
        ? [{ key: 'person', direction: 'asc' }]
        : groupBy === 'kind'
          ? [{ key: 'kind', direction: 'asc' }]
          : groupBy === 'type'
            ? [{ key: 'type', direction: 'asc' }]
            : groupBy === 'month'
              ? [{ key: 'when', direction: 'desc' }]
              : [];
    return sortRows(filtered, [...groupSort, ...sort], value);
  }, [entries, groupBy, kinds, search, sort, types]);

  const columns: DataGridColumn<LeaveLedgerEntryDto, SortKey>[] = [
    {
      id: 'when',
      label: 'When',
      sortKey: 'when',
      minWidth: 150,
      render: (entry) => (
        <Typography sx={{ fontSize: 12.5 }}>
          {new Date(entry.createdAt).toLocaleString('en-IN', {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}
        </Typography>
      ),
    },
    {
      id: 'person',
      label: 'Employee',
      sortKey: 'person',
      minWidth: 190,
      render: (entry) => (
        <Box>
          <Typography noWrap sx={{ fontSize: 13, fontWeight: 650 }}>
            {entry.employeeName ?? '—'}
          </Typography>
          <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>
            {entry.employeeCode}
          </Typography>
        </Box>
      ),
    },
    {
      id: 'kind',
      label: 'Change',
      sortKey: 'kind',
      minWidth: 160,
      render: (entry) => (
        <Typography sx={{ fontSize: 12.5 }}>{leaveLedgerKindLabels[entry.kind]}</Typography>
      ),
    },
    {
      id: 'type',
      label: 'Leave type',
      sortKey: 'type',
      render: (entry) => (
        <Typography sx={{ fontSize: 12.5 }}>{creditedTypeNames[entry.leaveType]}</Typography>
      ),
    },
    {
      id: 'days',
      label: 'Days',
      sortKey: 'days',
      align: 'right',
      render: (entry) => (
        <Typography
          sx={{
            fontSize: 13,
            fontWeight: 750,
            color:
              entry.days < 0 ? 'error.main' : entry.days > 0 ? 'success.main' : 'text.secondary',
          }}
        >
          {entry.days > 0
            ? `+${formatDays(entry.days)}`
            : entry.days === 0
              ? '—'
              : formatDays(entry.days)}
        </Typography>
      ),
    },
    {
      id: 'reason',
      label: 'Reason',
      sortKey: 'reason',
      minWidth: 260,
      render: (entry) => (
        <Typography noWrap sx={{ fontSize: 12.5 }} title={entry.reason}>
          {entry.reason}
          {entry.expiresOn && entry.kind !== 'comp_off_expiry'
            ? ` · use by ${entry.expiresOn}`
            : ''}
        </Typography>
      ),
    },
    {
      id: 'by',
      label: 'By',
      sortKey: 'by',
      minWidth: 130,
      render: (entry) => (
        <Typography
          sx={{ fontSize: 12.5, color: entry.createdByName ? undefined : 'text.secondary' }}
        >
          {entry.createdByName ?? 'Automatic'}
        </Typography>
      ),
    },
  ];
  const groupKeys = [...new Set(rows.map((entry) => groupFor(entry, groupBy).key))];

  return (
    <Stack spacing={2}>
      <Stack direction="row" sx={{ gap: 1.25, flexWrap: 'wrap', alignItems: 'center' }}>
        <TextField
          size="small"
          placeholder="Search person, reason, admin"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(0);
          }}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <Search size={15} />
                </InputAdornment>
              ),
            },
          }}
          sx={{ width: 260 }}
        />
        <MultiSelectFilter
          label="Change"
          values={kinds}
          options={(Object.keys(leaveLedgerKindLabels) as LeaveLedgerKind[]).map((kind) => ({
            value: kind,
            label: leaveLedgerKindLabels[kind],
          }))}
          onChange={setKinds}
          width={190}
        />
        <MultiSelectFilter
          label="Leave type"
          values={types}
          options={(Object.keys(creditedTypeNames) as CreditedLeaveType[]).map((type) => ({
            value: type,
            label: creditedTypeNames[type],
          }))}
          onChange={setTypes}
          width={160}
        />
        <TextField
          select
          size="small"
          label="Group by"
          value={groupBy}
          onChange={(event) => {
            setGroupBy(event.target.value as GroupBy);
            setCollapsed(new Set());
          }}
          sx={{ width: 160 }}
        >
          {(Object.keys(groupLabels) as GroupBy[]).map((option) => (
            <MenuItem key={option} value={option}>
              {groupLabels[option]}
            </MenuItem>
          ))}
        </TextField>
        <Tooltip title="Download the rows shown as CSV">
          <IconButton
            aria-label="Export CSV"
            onClick={() =>
              downloadCsv(
                `leave-history-${year}.csv`,
                [
                  'When',
                  'Employee',
                  'Code',
                  'Change',
                  'Leave type',
                  'Days',
                  'Reason',
                  'Use by',
                  'By',
                ],
                rows.map((entry) => [
                  entry.createdAt,
                  entry.employeeName ?? '',
                  entry.employeeCode ?? '',
                  leaveLedgerKindLabels[entry.kind],
                  creditedTypeNames[entry.leaveType],
                  entry.days,
                  entry.reason,
                  entry.expiresOn ?? '',
                  entry.createdByName ?? 'Automatic',
                ]),
              )
            }
          >
            <Download size={17} />
          </IconButton>
        </Tooltip>
        <Typography sx={{ ml: 'auto', fontSize: 12.5, color: 'text.secondary' }}>
          {rows.length} of {entries.length} changes in {year}
        </Typography>
      </Stack>
      {ledger.error && <Alert severity="error">{ledger.error.message}</Alert>}
      {ledger.isLoading ? (
        <Box sx={{ minHeight: 280, display: 'grid', placeItems: 'center' }}>
          <CircularProgress />
        </Box>
      ) : (
        <DataGrid
          ariaLabel="Leave balance history"
          rows={rows}
          columns={columns}
          getRowId={(entry) => entry.id}
          sort={sort}
          onSort={(key, additive) => setSort((current) => nextSort(current, key, additive))}
          page={page}
          rowsPerPage={rowsPerPage}
          onPageChange={setPage}
          onRowsPerPageChange={(size) => {
            setRowsPerPage(size);
            setPage(0);
          }}
          density="compact"
          height="62vh"
          emptyTitle="No changes yet"
          emptyMessage="Monthly credits, admin credits, comp off, carry forward and lapses appear here."
          getRowGroup={groupBy === 'none' ? undefined : (entry) => groupFor(entry, groupBy)}
          collapsedGroups={collapsed}
          onToggleGroup={(key) => setCollapsed((current) => toggleInSet(current, key))}
          renderGroupSummary={(groupRows) => {
            const total = groupRows.reduce((sum, entry) => sum + entry.days, 0);
            return `${total > 0 ? '+' : ''}${formatDays(total)} days`;
          }}
          rowNoun={{ one: 'change', other: 'changes' }}
        />
      )}
      {groupBy !== 'none' && groupKeys.length > 1 && (
        <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
          {groupKeys.length} groups — click a group heading to collapse it.
        </Typography>
      )}
    </Stack>
  );
}
