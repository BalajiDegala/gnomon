import {
  employmentTypeLabels,
  monthCreditStatusLabels,
  probationStatusLabels,
  type EmploymentType,
  type LeavePolicyPerson,
  type LeaveSheetRow,
  type MonthCreditStatus,
  type ProbationStatus,
} from '@gnomon/shared';
import {
  alpha,
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  IconButton,
  InputAdornment,
  MenuItem,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  BadgeCheck,
  CalendarPlus,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  Gift,
  Pencil,
  Plus,
  Rows3,
  Rows4,
  Save,
  Search,
  Undo2,
  Upload,
  UserCog,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';

import { ColumnPicker } from '../data-view/ColumnPicker';
import { DataGrid, type DataGridColumn, type GridSortRule } from '../data-view/DataGrid';
import { MultiSelectFilter } from '../data-view/MultiSelectFilter';
import { useStoredColumnOrder } from '../../lib/column-order';
import { downloadCsv, parseCsv } from '../../lib/csv';
import { useLeavePolicyOverview } from '../../lib/leave-policy';
import {
  AddLeaveDialog,
  CompOffDialog,
  CreditMonthDialog,
  EmploymentDialog,
} from './LeaveActionDialogs';
import { EditDate, EditDays, EditSelect } from './EditableCells';
import { formatDays, monthName, nextSort, sortRows, toggleInSet } from './grid-tools';
import { PersonLeaveDrawer } from './PersonLeaveDrawer';
import { leaveSheetCsv, readLeaveSheetCsv } from './sheet-csv';
import { SheetReviewDialog } from './SheetReviewDialog';

type ColumnId =
  | 'select'
  | 'name'
  | 'code'
  | 'department'
  | 'designation'
  | 'type'
  | 'probation'
  | 'joining'
  | 'casual'
  | 'earned'
  | 'compOff'
  | 'expiring'
  | 'credited'
  | 'month'
  | 'status';
type SortKey = Exclude<ColumnId, 'select'>;
type GroupBy = 'none' | 'department' | 'type' | 'probation' | 'status';

const columnLabels: Record<ColumnId, string> = {
  select: 'Select',
  name: 'Employee',
  code: 'Code',
  department: 'Department',
  designation: 'Designation',
  type: 'Type',
  probation: 'Probation',
  joining: 'Joined',
  casual: 'Casual/Sick',
  earned: 'Privilege',
  compOff: 'Comp off',
  expiring: 'Comp off expiring',
  credited: 'Credited this year',
  month: 'This month',
  status: 'Month status',
};
const allColumns = Object.keys(columnLabels).filter((id) => id !== 'select') as SortKey[];
const defaultVisible: SortKey[] = [
  'name',
  'department',
  'type',
  'probation',
  'casual',
  'earned',
  'compOff',
  'expiring',
  'month',
  'status',
];
const groupLabels: Record<GroupBy, string> = {
  none: 'No grouping',
  department: 'Department',
  type: 'Employment type',
  probation: 'Probation',
  status: 'Month status',
};
const statusColor: Record<MonthCreditStatus, 'success' | 'info' | 'warning' | 'default'> = {
  will_credit: 'info',
  credited: 'success',
  partly_credited: 'warning',
  not_eligible: 'default',
  nothing_to_credit: 'default',
};
const VISIBLE_KEY = 'gnomon:leave-policy:columns';
const ORDER_KEY = 'gnomon:leave-policy:column-order';

function readVisible(): SortKey[] {
  try {
    const raw = JSON.parse(localStorage.getItem(VISIBLE_KEY) ?? 'null') as unknown;
    if (Array.isArray(raw)) {
      const valid = raw.filter((id): id is SortKey => allColumns.includes(id as SortKey));
      if (valid.length) return valid;
    }
  } catch {
    // Use the defaults.
  }
  return defaultVisible;
}

function sortValue(person: LeavePolicyPerson, key: SortKey): string | number | null {
  switch (key) {
    case 'name':
      return person.name;
    case 'code':
      return person.employeeCode;
    case 'department':
      return person.department;
    case 'designation':
      return person.designation;
    case 'type':
      return person.employmentType;
    case 'probation':
      return person.probationStatus === 'on_probation' ? `0 ${person.probationEndDate ?? ''}` : '1';
    case 'joining':
      return person.joiningDate;
    case 'casual':
      return person.balances.casual;
    case 'earned':
      return person.balances.earned;
    case 'compOff':
      return person.balances.comp_off;
    case 'expiring':
      return person.compOffExpiring?.on ?? null;
    case 'credited':
      return person.creditedThisYear;
    case 'month':
      return person.month.casual + person.month.earned;
    case 'status':
      return monthCreditStatusLabels[person.month.status];
  }
}

function groupFor(person: LeavePolicyPerson, groupBy: GroupBy) {
  switch (groupBy) {
    case 'department':
      return { key: person.department ?? '', label: person.department ?? 'No department' };
    case 'type':
      return { key: person.employmentType, label: employmentTypeLabels[person.employmentType] };
    case 'probation':
      return {
        key: person.probationStatus,
        label: probationStatusLabels[person.probationStatus],
      };
    case 'status':
      return { key: person.month.status, label: monthCreditStatusLabels[person.month.status] };
    default:
      return { key: '', label: '' };
  }
}

/** Unsaved grid edits for one person. */
interface PersonEdit {
  employmentType?: EmploymentType;
  probationStatus?: ProbationStatus;
  probationEndDate?: string | null;
  joiningDate?: string | null;
  casual?: number;
  earned?: number;
  comp_off?: number;
}
type EditField = keyof PersonEdit;
const balanceFields = ['casual', 'earned', 'comp_off'] as const;

function originalOf(person: LeavePolicyPerson, field: EditField) {
  switch (field) {
    case 'casual':
    case 'earned':
    case 'comp_off':
      return person.balances[field];
    default:
      return person[field] ?? null;
  }
}

/** Grid edits as sheet rows for the server. */
function editsToRows(edits: ReadonlyMap<string, PersonEdit>): LeaveSheetRow[] {
  return [...edits.entries()].map(([employeeId, edit]) => {
    const { casual, earned, comp_off, ...details } = edit;
    const balances = Object.fromEntries(
      Object.entries({ casual, earned, comp_off }).filter(([, value]) => value !== undefined),
    );
    return {
      employeeId,
      ...details,
      ...(Object.keys(balances).length ? { balances } : {}),
    };
  });
}

interface ReviewState {
  title: string;
  rows: LeaveSheetRow[];
  readErrors: Array<{ line?: number; message: string }>;
  defaultReason: string;
  fromGrid: boolean;
}

function Balance({ value, blocked }: { value: number | null; blocked?: boolean }) {
  return (
    // A native hover text: an MUI Tooltip on every balance cell made the grid slow to draw.
    <Typography
      title={blocked ? 'Cannot be applied for (policy or probation)' : undefined}
      sx={{
        fontSize: 12.5,
        fontWeight: 650,
        color:
          value === null
            ? 'text.disabled'
            : value < 0
              ? 'error.main'
              : blocked
                ? 'text.secondary'
                : 'text.primary',
        textDecoration: blocked && value !== null ? 'line-through' : undefined,
      }}
    >
      {value === null ? 'Not set' : formatDays(value)}
    </Typography>
  );
}

/**
 * Everyone with their employment details, balances and the selected month's
 * credit. Filter, group, sort, pick columns, select people and act on them.
 */
export function PeopleCreditsTab({
  month,
  onMonthChange,
  expiryDays,
  onMessage,
}: {
  month: string;
  onMonthChange: (month: string) => void;
  expiryDays: number;
  onMessage: (message: string) => void;
}) {
  const overview = useLeavePolicyOverview(month);
  const people = useMemo(() => overview.data?.people ?? [], [overview.data]);

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string[]>([]);
  const [probationFilter, setProbationFilter] = useState<string[]>([]);
  const [departmentFilter, setDepartmentFilter] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState<GroupBy>('none');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<GridSortRule<SortKey>[]>([{ key: 'name', direction: 'asc' }]);
  const [visible, setVisible] = useState<SortKey[]>(readVisible);
  const columnOrder = useStoredColumnOrder<SortKey>(ORDER_KEY, allColumns);
  const [density, setDensity] = useState<'comfortable' | 'compact'>('compact');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(50);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<
    'month' | 'monthAll' | 'add' | 'compoff' | 'employment' | null
  >(null);
  const [drawerPerson, setDrawerPerson] = useState<LeavePolicyPerson | null>(null);
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState<Map<string, PersonEdit>>(new Map());
  const [review, setReview] = useState<ReviewState | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const year = Number(month.slice(0, 4));

  // Balances belong to a year: edits made for another year are dropped.
  useEffect(() => setEdits(new Map()), [year]);

  useEffect(() => {
    try {
      localStorage.setItem(VISIBLE_KEY, JSON.stringify(visible));
    } catch {
      // Preferences are a convenience.
    }
  }, [visible]);

  const departments = useMemo(
    () =>
      [...new Set(people.map((person) => person.department ?? ''))]
        .sort()
        .map((name) => ({ value: name, label: name || 'No department' })),
    [people],
  );

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return people.filter(
      (person) =>
        (!term ||
          [person.name, person.employeeCode, person.department, person.designation]
            .filter(Boolean)
            .some((text) => text!.toLowerCase().includes(term))) &&
        (!typeFilter.length || typeFilter.includes(person.employmentType)) &&
        (!probationFilter.length || probationFilter.includes(person.probationStatus)) &&
        (!departmentFilter.length || departmentFilter.includes(person.department ?? '')) &&
        (!statusFilter.length || statusFilter.includes(person.month.status)),
    );
  }, [departmentFilter, people, probationFilter, search, statusFilter, typeFilter]);

  const rows = useMemo(() => {
    const groupRule: GridSortRule<SortKey>[] =
      groupBy === 'none'
        ? []
        : [
            {
              key:
                groupBy === 'department'
                  ? 'department'
                  : groupBy === 'type'
                    ? 'type'
                    : groupBy === 'probation'
                      ? 'probation'
                      : 'status',
              direction: 'asc',
            },
          ];
    return sortRows(filtered, [...groupRule, ...sort], sortValue);
  }, [filtered, groupBy, sort]);

  // Selection follows the data: people who disappear are dropped.
  useEffect(() => {
    setSelected((current) => {
      const ids = new Set(people.map((person) => person.employeeId));
      const next = new Set([...current].filter((id) => ids.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [people]);
  useEffect(
    () => setPage(0),
    [search, typeFilter, probationFilter, departmentFilter, statusFilter],
  );

  const selectedPeople = people.filter((person) => selected.has(person.employeeId));

  const editCount = [...edits.values()].reduce((sum, edit) => sum + Object.keys(edit).length, 0);
  const isEdited = (person: LeavePolicyPerson, field: EditField) =>
    Boolean(edits.get(person.employeeId) && field in edits.get(person.employeeId)!);
  function current<Field extends EditField>(
    person: LeavePolicyPerson,
    field: Field,
  ): NonNullable<PersonEdit[Field]> | null {
    const edit = edits.get(person.employeeId);
    const value = edit && field in edit ? edit[field] : originalOf(person, field);
    return (value ?? null) as NonNullable<PersonEdit[Field]> | null;
  }
  /** Change one cell; when the row is ticked with others, change all ticked rows. */
  const setEdit = <Field extends EditField>(
    person: LeavePolicyPerson,
    field: Field,
    value: PersonEdit[Field],
  ) => {
    const targets =
      selected.has(person.employeeId) && selected.size > 1 ? selectedPeople : [person];
    setEdits((existing) => {
      const next = new Map(existing);
      for (const target of targets) {
        const edit: PersonEdit = { ...next.get(target.employeeId) };
        if (value === originalOf(target, field)) delete edit[field];
        else edit[field] = value;
        if (Object.keys(edit).length) next.set(target.employeeId, edit);
        else next.delete(target.employeeId);
      }
      return next;
    });
  };

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const parsed = readLeaveSheetCsv(parseCsv(await file.text()));
    setReview({
      title: `Import ${file.name}`,
      rows: parsed.rows,
      readErrors: parsed.errors,
      defaultReason: `Balances imported from ${file.name}`,
      fromGrid: false,
    });
  };
  const filteredIds = rows.map((person) => person.employeeId);
  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every((id) => selected.has(id));
  const someFilteredSelected = filteredIds.some((id) => selected.has(id));

  const totals = useMemo(() => {
    const willCredit = people.filter(
      (person) =>
        person.month.status === 'will_credit' || person.month.status === 'partly_credited',
    );
    return {
      people: people.length,
      willCredit: willCredit.length,
      willCreditDays: willCredit.reduce(
        (sum, person) => sum + person.month.casual + person.month.earned,
        0,
      ),
      credited: people.filter((person) => person.month.status === 'credited').length,
      probation: people.filter((person) => person.probationStatus === 'on_probation').length,
      contract: people.filter((person) => person.employmentType === 'contract').length,
      expiring: people.filter((person) => person.compOffExpiring).length,
    };
  }, [people]);

  const columnDefs: Record<SortKey, DataGridColumn<LeavePolicyPerson, SortKey>> = {
    name: {
      id: 'name',
      label: columnLabels.name,
      sortKey: 'name',
      minWidth: 200,
      sticky: true,
      render: (person) => (
        <Box sx={{ minWidth: 0 }}>
          <Typography noWrap sx={{ fontSize: 13, fontWeight: 650 }}>
            {person.name}
          </Typography>
          <Typography noWrap sx={{ fontSize: 11, color: 'text.secondary' }}>
            {person.employeeCode}
          </Typography>
        </Box>
      ),
    },
    code: {
      id: 'code',
      label: columnLabels.code,
      sortKey: 'code',
      render: (person) => <Typography sx={{ fontSize: 12.5 }}>{person.employeeCode}</Typography>,
    },
    department: {
      id: 'department',
      label: columnLabels.department,
      sortKey: 'department',
      minWidth: 150,
      render: (person) => (
        <Typography
          noWrap
          sx={{ fontSize: 12.5, color: person.department ? undefined : 'text.disabled' }}
        >
          {person.department ?? 'Not set'}
        </Typography>
      ),
    },
    designation: {
      id: 'designation',
      label: columnLabels.designation,
      sortKey: 'designation',
      minWidth: 140,
      render: (person) => (
        <Typography noWrap sx={{ fontSize: 12.5 }}>
          {person.designation ?? '—'}
        </Typography>
      ),
    },
    type: {
      id: 'type',
      label: columnLabels.type,
      sortKey: 'type',
      minWidth: editing ? 120 : undefined,
      render: (person) =>
        editing ? (
          <EditSelect
            column="type"
            label={`Employment type for ${person.name}`}
            value={current(person, 'employmentType') ?? 'permanent'}
            options={[
              { value: 'permanent', label: employmentTypeLabels.permanent },
              { value: 'contract', label: employmentTypeLabels.contract },
            ]}
            edited={isEdited(person, 'employmentType')}
            onChange={(value) => setEdit(person, 'employmentType', value)}
          />
        ) : (
          <Chip
            size="small"
            variant={person.employmentType === 'contract' ? 'filled' : 'outlined'}
            label={employmentTypeLabels[person.employmentType]}
          />
        ),
    },
    probation: {
      id: 'probation',
      label: columnLabels.probation,
      sortKey: 'probation',
      minWidth: editing ? 150 : 130,
      render: (person) =>
        editing ? (
          <Stack spacing={0.5}>
            <EditSelect
              column="probation"
              label={`Probation for ${person.name}`}
              value={current(person, 'probationStatus') ?? 'confirmed'}
              options={[
                { value: 'on_probation', label: probationStatusLabels.on_probation },
                { value: 'confirmed', label: probationStatusLabels.confirmed },
              ]}
              edited={isEdited(person, 'probationStatus')}
              onChange={(value) => setEdit(person, 'probationStatus', value)}
            />
            {current(person, 'probationStatus') === 'on_probation' && (
              <EditDate
                column="probationEnd"
                label={`Probation end for ${person.name}`}
                value={current(person, 'probationEndDate')}
                edited={isEdited(person, 'probationEndDate')}
                onChange={(value) => setEdit(person, 'probationEndDate', value)}
              />
            )}
          </Stack>
        ) : person.probationStatus === 'on_probation' ? (
          <Box>
            <Chip size="small" color="warning" label="On probation" />
            {person.probationEndDate && (
              <Typography sx={{ fontSize: 10.5, color: 'text.secondary', mt: 0.25 }}>
                until {person.probationEndDate}
              </Typography>
            )}
          </Box>
        ) : (
          <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>Confirmed</Typography>
        ),
    },
    joining: {
      id: 'joining',
      label: columnLabels.joining,
      sortKey: 'joining',
      minWidth: editing ? 140 : undefined,
      render: (person) =>
        editing ? (
          <EditDate
            column="joining"
            label={`Joining date for ${person.name}`}
            value={current(person, 'joiningDate')}
            edited={isEdited(person, 'joiningDate')}
            onChange={(value) => setEdit(person, 'joiningDate', value)}
          />
        ) : (
          <Typography
            sx={{ fontSize: 12.5, color: person.joiningDate ? undefined : 'text.disabled' }}
          >
            {person.joiningDate ?? 'Not set'}
          </Typography>
        ),
    },
    casual: {
      id: 'casual',
      label: columnLabels.casual,
      sortKey: 'casual',
      align: 'right',
      render: (person) =>
        editing ? (
          <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
            <EditDays
              column="casual"
              label={`${columnLabels.casual} balance for ${person.name}`}
              value={current(person, 'casual')}
              edited={isEdited(person, 'casual')}
              muted={person.blockedLeaveTypes.includes('casual')}
              onCommit={(value) => setEdit(person, 'casual', value)}
            />
          </Box>
        ) : (
          <Balance
            value={person.balances.casual}
            blocked={person.blockedLeaveTypes.includes('casual')}
          />
        ),
    },
    earned: {
      id: 'earned',
      label: columnLabels.earned,
      sortKey: 'earned',
      align: 'right',
      render: (person) =>
        editing ? (
          <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
            <EditDays
              column="earned"
              label={`${columnLabels.earned} balance for ${person.name}`}
              value={current(person, 'earned')}
              edited={isEdited(person, 'earned')}
              muted={person.blockedLeaveTypes.includes('earned')}
              onCommit={(value) => setEdit(person, 'earned', value)}
            />
          </Box>
        ) : (
          <Balance
            value={person.balances.earned}
            blocked={person.blockedLeaveTypes.includes('earned')}
          />
        ),
    },
    compOff: {
      id: 'compOff',
      label: columnLabels.compOff,
      sortKey: 'compOff',
      align: 'right',
      render: (person) =>
        editing ? (
          <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
            <EditDays
              column="compOff"
              label={`${columnLabels.compOff} balance for ${person.name}`}
              value={current(person, 'comp_off')}
              edited={isEdited(person, 'comp_off')}
              muted={person.blockedLeaveTypes.includes('comp_off')}
              onCommit={(value) => setEdit(person, 'comp_off', value)}
            />
          </Box>
        ) : (
          <Balance
            value={person.balances.comp_off}
            blocked={person.blockedLeaveTypes.includes('comp_off')}
          />
        ),
    },
    expiring: {
      id: 'expiring',
      label: columnLabels.expiring,
      sortKey: 'expiring',
      minWidth: 150,
      render: (person) =>
        person.compOffExpiring ? (
          <Chip
            size="small"
            color="warning"
            variant="outlined"
            label={`${formatDays(person.compOffExpiring.days)} by ${person.compOffExpiring.on}`}
          />
        ) : (
          <Typography sx={{ fontSize: 12.5, color: 'text.disabled' }}>—</Typography>
        ),
    },
    credited: {
      id: 'credited',
      label: columnLabels.credited,
      sortKey: 'credited',
      align: 'right',
      render: (person) => (
        <Typography sx={{ fontSize: 12.5 }}>{formatDays(person.creditedThisYear)}</Typography>
      ),
    },
    month: {
      id: 'month',
      label: columnLabels.month,
      sortKey: 'month',
      minWidth: 150,
      render: (person) => {
        const parts = [
          person.month.casual ? `${formatDays(person.month.casual)} CL` : '',
          person.month.earned ? `${formatDays(person.month.earned)} PL` : '',
        ].filter(Boolean);
        return (
          <Typography sx={{ fontSize: 12.5, color: parts.length ? undefined : 'text.disabled' }}>
            {parts.length ? `+${parts.join(' · ')}` : '—'}
          </Typography>
        );
      },
    },
    status: {
      id: 'status',
      label: columnLabels.status,
      sortKey: 'status',
      minWidth: 170,
      render: (person) => (
        <Box>
          <Chip
            size="small"
            color={statusColor[person.month.status]}
            variant={person.month.status === 'credited' ? 'filled' : 'outlined'}
            label={monthCreditStatusLabels[person.month.status]}
          />
          {person.month.note && (
            <Typography noWrap sx={{ fontSize: 10.5, color: 'text.secondary', mt: 0.25 }}>
              {person.month.note}
            </Typography>
          )}
        </Box>
      ),
    },
  };

  const selectColumn: DataGridColumn<LeavePolicyPerson, SortKey> = {
    id: 'select',
    label: 'Select',
    width: 52,
    header: (
      <Checkbox
        size="small"
        checked={allFilteredSelected}
        indeterminate={!allFilteredSelected && someFilteredSelected}
        slotProps={{ input: { 'aria-label': 'Select everyone shown' } }}
        onChange={() =>
          setSelected((current) => {
            const next = new Set(current);
            if (allFilteredSelected) filteredIds.forEach((id) => next.delete(id));
            else filteredIds.forEach((id) => next.add(id));
            return next;
          })
        }
      />
    ),
    render: (person) => (
      <Checkbox
        size="small"
        checked={selected.has(person.employeeId)}
        slotProps={{ input: { 'aria-label': `Select ${person.name}` } }}
        onChange={() => setSelected((current) => toggleInSet(current, person.employeeId))}
      />
    ),
  };

  const groupedColumn: Partial<Record<GroupBy, SortKey>> = {
    department: 'department',
    type: 'type',
    probation: 'probation',
    status: 'status',
  };
  const gridColumns = [
    selectColumn,
    ...columnOrder.order
      .filter((id) => visible.includes(id) && groupedColumn[groupBy] !== id)
      .map((id) => columnDefs[id]),
  ];
  const groupKeys = [...new Set(rows.map((person) => groupFor(person, groupBy).key))];
  const filtersActive =
    search ||
    typeFilter.length ||
    probationFilter.length ||
    departmentFilter.length ||
    statusFilter.length;

  const exportCsv = () => {
    const sheet = leaveSheetCsv(rows);
    downloadCsv(`leave-policy-${month}.csv`, sheet.headers, sheet.rows);
  };

  const fieldSx = { bgcolor: 'var(--g-base)' };

  return (
    <Stack spacing={2}>
      {/* Summary */}
      <Box
        sx={{
          display: 'grid',
          gap: 1.25,
          gridTemplateColumns: { xs: 'repeat(2, 1fr)', md: 'repeat(3, 1fr)', xl: 'repeat(6, 1fr)' },
        }}
      >
        {[
          ['People', totals.people, null],
          [
            `To credit for ${monthName(month)}`,
            totals.willCredit,
            `${formatDays(totals.willCreditDays)} days`,
          ],
          ['Already credited', totals.credited, null],
          ['On probation', totals.probation, null],
          ['Contract', totals.contract, null],
          ['Comp off expiring in 30 days', totals.expiring, null],
        ].map(([label, value, detail]) => (
          <Box
            key={String(label)}
            sx={{
              p: 1.5,
              borderRadius: '16px',
              border: '1px solid var(--g-border)',
              bgcolor: 'var(--g-base)',
              boxShadow: 'var(--g-raised-sm)',
            }}
          >
            <Typography sx={{ fontSize: 11.5, color: 'text.secondary', fontWeight: 650 }}>
              {label}
            </Typography>
            <Typography sx={{ fontSize: 20, fontWeight: 750 }}>
              {overview.isLoading ? '…' : value}
              {detail && (
                <Typography
                  component="span"
                  sx={{ ml: 0.75, fontSize: 12, color: 'text.secondary' }}
                >
                  {detail}
                </Typography>
              )}
            </Typography>
          </Box>
        ))}
      </Box>

      {/* Toolbar */}
      <Stack direction="row" sx={{ gap: 1.25, flexWrap: 'wrap', alignItems: 'center' }}>
        <TextField
          size="small"
          type="month"
          label="Month"
          value={month}
          onChange={(event) => event.target.value && onMonthChange(event.target.value)}
          slotProps={{ inputLabel: { shrink: true } }}
          sx={{ width: 170, ...fieldSx }}
        />
        <TextField
          size="small"
          placeholder="Search name, code, department"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <Search size={15} />
                </InputAdornment>
              ),
            },
          }}
          sx={{ width: 250, ...fieldSx }}
        />
        <MultiSelectFilter
          label="Type"
          values={typeFilter}
          options={[
            { value: 'permanent', label: 'Permanent' },
            { value: 'contract', label: 'Contract' },
          ]}
          onChange={setTypeFilter}
          width={140}
          sx={fieldSx}
        />
        <MultiSelectFilter
          label="Probation"
          values={probationFilter}
          options={[
            { value: 'on_probation', label: 'On probation' },
            { value: 'confirmed', label: 'Confirmed' },
          ]}
          onChange={setProbationFilter}
          width={150}
          sx={fieldSx}
        />
        <MultiSelectFilter
          label="Department"
          values={departmentFilter}
          options={departments}
          onChange={setDepartmentFilter}
          width={170}
          sx={fieldSx}
        />
        <MultiSelectFilter
          label="Month status"
          values={statusFilter}
          options={(Object.keys(monthCreditStatusLabels) as MonthCreditStatus[]).map((status) => ({
            value: status,
            label: monthCreditStatusLabels[status],
          }))}
          onChange={setStatusFilter}
          width={170}
          sx={fieldSx}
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
          sx={{ width: 170, ...fieldSx }}
        >
          {(Object.keys(groupLabels) as GroupBy[]).map((option) => (
            <MenuItem key={option} value={option}>
              {groupLabels[option]}
            </MenuItem>
          ))}
        </TextField>
        {groupBy !== 'none' && (
          <Tooltip
            title={
              collapsed.size === groupKeys.length ? 'Expand all groups' : 'Collapse all groups'
            }
          >
            <IconButton
              onClick={() =>
                setCollapsed(collapsed.size === groupKeys.length ? new Set() : new Set(groupKeys))
              }
            >
              {collapsed.size === groupKeys.length ? (
                <ChevronsUpDown size={17} />
              ) : (
                <ChevronsDownUp size={17} />
              )}
            </IconButton>
          </Tooltip>
        )}
        <ColumnPicker
          columns={columnOrder.order.map((id) => ({ id, label: columnLabels[id] }))}
          visible={visible}
          onChange={setVisible}
          onReset={() => {
            setVisible(defaultVisible);
            columnOrder.reset();
          }}
        />
        <ToggleButtonGroup
          exclusive
          size="small"
          value={density}
          onChange={(_event, value: 'comfortable' | 'compact' | null) => value && setDensity(value)}
          aria-label="Row density"
        >
          <ToggleButton value="comfortable" aria-label="Comfortable rows">
            <Rows3 size={16} />
          </ToggleButton>
          <ToggleButton value="compact" aria-label="Compact rows">
            <Rows4 size={16} />
          </ToggleButton>
        </ToggleButtonGroup>
        <Tooltip title="Download the rows shown. Edit the file and import it back to change many people at once.">
          <Button color="inherit" startIcon={<Download size={15} />} onClick={exportCsv}>
            Export CSV
          </Button>
        </Tooltip>
        <Tooltip title="Set employment type, probation, joining date and balances from a CSV. You see every change before it is saved.">
          <Button
            color="inherit"
            startIcon={<Upload size={15} />}
            onClick={() => fileInput.current?.click()}
          >
            Import CSV
          </Button>
        </Tooltip>
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={(event) => void importFile(event)}
        />
        <Button
          variant={editing ? 'contained' : 'outlined'}
          color={editing ? 'primary' : 'inherit'}
          startIcon={<Pencil size={15} />}
          onClick={() => setEditing((value) => !value)}
          aria-pressed={editing}
        >
          {editing ? 'Done editing' : 'Edit in grid'}
        </Button>
        {filtersActive ? (
          <Button
            size="small"
            color="inherit"
            startIcon={<X size={14} />}
            onClick={() => {
              setSearch('');
              setTypeFilter([]);
              setProbationFilter([]);
              setDepartmentFilter([]);
              setStatusFilter([]);
            }}
          >
            Clear filters
          </Button>
        ) : null}
        <Box sx={{ flex: 1 }} />
        <Button
          variant="contained"
          startIcon={<CalendarPlus size={15} />}
          disabled={!totals.willCredit}
          onClick={() => setDialog('monthAll')}
        >
          Credit {monthName(month)} for everyone
        </Button>
      </Stack>

      {/* Selection actions */}
      {selected.size > 0 && (
        <Stack
          direction="row"
          sx={{
            gap: 1,
            flexWrap: 'wrap',
            alignItems: 'center',
            px: 1.5,
            py: 1,
            borderRadius: '14px',
            bgcolor: 'var(--g-accent-soft)',
            border: '1px solid var(--g-border)',
          }}
        >
          <Typography sx={{ fontSize: 13, fontWeight: 700, mr: 1 }}>
            {selected.size} selected
          </Typography>
          <Button
            size="small"
            startIcon={<CalendarPlus size={14} />}
            onClick={() => setDialog('month')}
          >
            Credit {monthName(month)}
          </Button>
          <Button size="small" startIcon={<Plus size={14} />} onClick={() => setDialog('add')}>
            Add leave
          </Button>
          <Button size="small" startIcon={<Gift size={14} />} onClick={() => setDialog('compoff')}>
            Grant comp off
          </Button>
          <Button
            size="small"
            startIcon={<UserCog size={14} />}
            onClick={() => setDialog('employment')}
          >
            Employment &amp; probation
          </Button>
          <Box sx={{ flex: 1 }} />
          {!allFilteredSelected && rows.length > 0 && (
            <Button
              size="small"
              color="inherit"
              startIcon={<BadgeCheck size={14} />}
              onClick={() => setSelected(new Set([...selected, ...filteredIds]))}
            >
              Select all {rows.length} shown
            </Button>
          )}
          <Button
            size="small"
            color="inherit"
            startIcon={<X size={14} />}
            onClick={() => setSelected(new Set())}
          >
            Clear selection
          </Button>
        </Stack>
      )}

      {editing && editCount === 0 && (
        <Alert severity="info" onClose={() => setEditing(false)}>
          Change type, probation, joining date and balances right in the table. Enter keeps a cell
          and moves down. Tick several rows first and a change goes to all of them. Balances are the
          days available in {year}; nothing is saved until you review the changes.
        </Alert>
      )}
      {editCount > 0 && (
        <Stack
          direction="row"
          sx={{
            gap: 1,
            flexWrap: 'wrap',
            alignItems: 'center',
            px: 1.5,
            py: 1,
            borderRadius: '14px',
            bgcolor: (theme) => alpha(theme.palette.warning.main, 0.14),
            border: '1px solid',
            borderColor: 'warning.main',
            position: 'sticky',
            top: 8,
            zIndex: 3,
          }}
        >
          <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
            {editCount} unsaved change{editCount === 1 ? '' : 's'} for {edits.size}{' '}
            {edits.size === 1 ? 'person' : 'people'}
          </Typography>
          <Box sx={{ flex: 1 }} />
          <Button
            size="small"
            color="inherit"
            startIcon={<Undo2 size={14} />}
            onClick={() => setEdits(new Map())}
          >
            Discard
          </Button>
          <Button
            size="small"
            variant="contained"
            startIcon={<Save size={14} />}
            onClick={() =>
              setReview({
                title: 'Review changes',
                rows: editsToRows(edits),
                readErrors: [],
                defaultReason: 'Balance corrected on the Leave policy page',
                fromGrid: true,
              })
            }
          >
            Review &amp; save
          </Button>
        </Stack>
      )}

      {overview.error && <Alert severity="error">{overview.error.message}</Alert>}

      {overview.isLoading ? (
        <Box sx={{ minHeight: 320, display: 'grid', placeItems: 'center' }}>
          <CircularProgress aria-label="Loading people" />
        </Box>
      ) : (
        <DataGrid
          ariaLabel="Leave policy by person"
          rows={rows}
          columns={gridColumns}
          getRowId={(person) => person.employeeId}
          sort={sort}
          onSort={(key, additive) => setSort((current) => nextSort(current, key, additive))}
          page={page}
          rowsPerPage={rowsPerPage}
          onPageChange={setPage}
          onRowsPerPageChange={(value) => {
            setRowsPerPage(value);
            setPage(0);
          }}
          density={density}
          height="62vh"
          emptyTitle={people.length ? 'Nobody matches these filters' : 'No people yet'}
          emptyMessage={
            people.length
              ? 'Change or clear the filters.'
              : 'People appear here once they are in the directory.'
          }
          getRowGroup={groupBy === 'none' ? undefined : (person) => groupFor(person, groupBy)}
          collapsedGroups={collapsed}
          onToggleGroup={(key) => setCollapsed((current) => toggleInSet(current, key))}
          renderGroupSummary={(groupRows) => {
            const days = groupRows.reduce(
              (sum, person) =>
                sum +
                (person.month.status === 'will_credit' || person.month.status === 'partly_credited'
                  ? person.month.casual + person.month.earned
                  : 0),
              0,
            );
            return days ? `${formatDays(days)} days to credit` : null;
          }}
          rowNoun={{ one: 'person', other: 'people' }}
          onRowClick={editing ? undefined : setDrawerPerson}
          onColumnMove={(columnId, targetId, place) => {
            if (columnId === 'select' || targetId === 'select') return;
            columnOrder.move(columnId, targetId, place);
          }}
        />
      )}

      <CreditMonthDialog
        open={dialog === 'month' || dialog === 'monthAll'}
        month={month}
        people={dialog === 'month' ? selectedPeople : []}
        onClose={() => setDialog(null)}
        onDone={onMessage}
      />
      <AddLeaveDialog
        open={dialog === 'add'}
        people={selectedPeople}
        onClose={() => setDialog(null)}
        onDone={onMessage}
      />
      <CompOffDialog
        open={dialog === 'compoff'}
        people={selectedPeople}
        expiryDays={expiryDays}
        onClose={() => setDialog(null)}
        onDone={onMessage}
      />
      <EmploymentDialog
        open={dialog === 'employment'}
        people={selectedPeople}
        onClose={() => setDialog(null)}
        onDone={onMessage}
      />
      <SheetReviewDialog
        open={review !== null}
        title={review?.title ?? ''}
        rows={review?.rows ?? []}
        readErrors={review?.readErrors}
        year={year}
        defaultReason={review?.defaultReason ?? ''}
        onClose={() => setReview(null)}
        onApplied={(message) => {
          if (review?.fromGrid) setEdits(new Map());
          onMessage(message);
        }}
      />
      <PersonLeaveDrawer
        person={drawerPerson}
        year={year}
        onClose={() => setDrawerPerson(null)}
        onAction={(action) => {
          if (!drawerPerson) return;
          setSelected(new Set([drawerPerson.employeeId]));
          setDrawerPerson(null);
          setDialog(action);
        }}
      />
    </Stack>
  );
}
