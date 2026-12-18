import {
  userDirectoryMatchLabels,
  userDirectoryRowActionLabels,
  type UserDirectoryImportResponse,
  type UserDirectoryPreview,
  type UserDirectoryPreviewRow,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { ShieldCheck, UploadCloud, UsersRound } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';

import { useApprovalPreferences } from '../lib/approval-preferences';
import { shiftDate, todayWorkDate } from '../lib/attendance-view';
import { previewUsersCsv, USERS_CSV_COLUMNS, type UsersCsvPreview } from '../lib/users-csv';
import { ConfirmDialog } from './ConfirmDialog';

const MAX_BACKFILL_DAYS = 92;
const PAGE_SIZES = [25, 50, 100];

type ResultFilter = 'all' | 'new' | 'update' | 'unchanged' | 'warnings' | 'errors' | 'not_in_file';

function shortDate(date: string | null): string {
  if (!date) return '—';
  return new Date(`${date}T00:00:00.000Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const actionColor = {
  new: 'success',
  update: 'warning',
  unchanged: 'default',
} as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The request failed.';
}

function matches(search: string, ...values: Array<string | null | undefined>): boolean {
  if (!search) return true;
  return values.some((value) => value?.toLowerCase().includes(search));
}

/** A compact scrolling table with a sticky header and paging. */
function PagedTable<T>({
  testId,
  rows,
  columns,
  rowKey,
}: {
  testId: string;
  rows: T[];
  columns: Array<{ label: string; width?: number; render: (row: T) => ReactNode }>;
  rowKey: (row: T) => string;
}) {
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]!);
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const shownPage = Math.min(page, lastPage);
  const shown = rows.slice(shownPage * pageSize, shownPage * pageSize + pageSize);
  return (
    <Box data-testid={testId}>
      <TableContainer
        sx={{ maxHeight: 520, border: 1, borderColor: 'divider', borderRadius: '10px' }}
      >
        <Table size="small" stickyHeader>
          <TableHead>
            <TableRow>
              {columns.map((column) => (
                <TableCell
                  key={column.label}
                  sx={{
                    fontWeight: 800,
                    fontSize: 12,
                    whiteSpace: 'nowrap',
                    minWidth: column.width,
                  }}
                >
                  {column.label}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {shown.map((row) => (
              <TableRow key={rowKey(row)} hover>
                {columns.map((column) => (
                  <TableCell key={column.label} sx={{ fontSize: 12.5, verticalAlign: 'top' }}>
                    {column.render(row)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
            {shown.length === 0 && (
              <TableRow>
                <TableCell colSpan={columns.length} sx={{ color: 'text.secondary' }}>
                  Nothing to show.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
      <TablePagination
        component="div"
        count={rows.length}
        page={shownPage}
        onPageChange={(_, next) => setPage(next)}
        rowsPerPage={pageSize}
        rowsPerPageOptions={PAGE_SIZES}
        onRowsPerPageChange={(event) => {
          setPageSize(Number(event.target.value));
          setPage(0);
        }}
      />
    </Box>
  );
}

function Muted({ children }: { children: ReactNode }) {
  return (
    <Typography component="div" sx={{ fontSize: 11.5, color: 'text.secondary' }}>
      {children}
    </Typography>
  );
}

function PersonCell({ row }: { row: { fullName: string; userId: string; email: string } }) {
  return (
    <>
      <Typography sx={{ fontSize: 12.5, fontWeight: 700 }}>{row.fullName || '—'}</Typography>
      <Muted>
        {row.userId} · {row.email}
      </Muted>
    </>
  );
}

/** Joining / existing dates for a validated row. */
function DatesCell({ row }: { row: UserDirectoryPreviewRow }) {
  if (!row.existing) {
    return (
      <>
        <Typography sx={{ fontSize: 12.5, fontWeight: 700, color: 'success.main' }}>
          Added on import
        </Typography>
        <Muted>Attendance counted from {shortDate(row.countFrom)}</Muted>
      </>
    );
  }
  return (
    <>
      <Typography sx={{ fontSize: 12.5 }}>
        In Gnomon since {shortDate(row.existing.addedOn)}
      </Typography>
      <Muted>
        {row.existing.lastImportedOn
          ? `Last users.csv update ${shortDate(row.existing.lastImportedOn)}`
          : 'Never updated from users.csv'}
      </Muted>
      <Muted>
        {row.existing.counted
          ? `Counted from ${shortDate(row.existing.countedFrom)}`
          : 'Attendance not counted'}
      </Muted>
    </>
  );
}

function DetailsCell({ row }: { row: UserDirectoryPreviewRow }) {
  const lines: ReactNode[] = [];
  if (row.existing && row.matchedBy && row.matchedBy !== 'employee_id') {
    lines.push(
      <Muted key="match">
        Matched by {userDirectoryMatchLabels[row.matchedBy]} to {row.existing.name} (
        {row.existing.employeeCode})
      </Muted>,
    );
  }
  for (const change of row.changes) {
    lines.push(
      <Typography key={change.field} sx={{ fontSize: 12 }}>
        <b>{change.label}:</b> {change.from ?? '(empty)'} → {change.to ?? '(empty)'}
      </Typography>,
    );
  }
  if (row.doorProfileName) {
    lines.push(
      <Muted key="door">Door / biometric punches of {row.doorProfileName} will be linked</Muted>,
    );
  }
  for (const warning of row.warnings) {
    lines.push(
      <Typography key={warning} sx={{ fontSize: 12, color: 'warning.main' }}>
        {warning}
      </Typography>,
    );
  }
  return lines.length > 0 ? <Stack spacing={0.25}>{lines}</Stack> : <Muted>—</Muted>;
}

function LocalPreview({ preview, fileName }: { preview: UsersCsvPreview; fileName: string }) {
  const [search, setSearch] = useState('');
  const withProblems = preview.rows.filter((row) => row.problems.length > 0).length;
  const query = search.trim().toLowerCase();
  const rows = preview.rows.filter((row) =>
    matches(query, row.employeeId, row.fullName, row.userId, row.email, row.departmentName),
  );
  return (
    <Stack spacing={1.25} data-testid="users-csv-preview">
      {preview.missingColumns.length > 0 ? (
        <Alert severity="error">
          {fileName} is missing column{preview.missingColumns.length === 1 ? '' : 's'}:{' '}
          {preview.missingColumns.join(', ')}. Expected: {USERS_CSV_COLUMNS.join(', ')}.
        </Alert>
      ) : (
        <Alert severity={withProblems > 0 ? 'warning' : 'info'}>
          <b>{fileName}</b>: {preview.rows.length} people.
          {withProblems > 0 &&
            ` ${withProblems} rows have problems and will be skipped.`} Click <b>Validate</b> to see
          who is new, who already exists and what changes.
        </Alert>
      )}
      <TextField
        size="small"
        placeholder="Search Emp ID, name, user ID, mail or department"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        sx={{ maxWidth: 420 }}
      />
      <PagedTable
        testId="users-csv-preview-table"
        rows={rows}
        rowKey={(row) => String(row.rowNumber)}
        columns={[
          { label: 'Row', render: (row) => row.rowNumber },
          { label: 'Emp ID', render: (row) => row.employeeId || '—' },
          { label: 'Person', width: 220, render: (row) => <PersonCell row={row} /> },
          { label: 'Department', render: (row) => row.departmentName || '—' },
          { label: 'Designation', render: (row) => row.designation || '—' },
          {
            label: 'Leave approvers',
            width: 160,
            render: (row) =>
              [row.leaveApprover1, row.leaveApprover2].filter(Boolean).join(' → ') || '—',
          },
          {
            label: 'Check',
            width: 160,
            render: (row) =>
              row.problems.length === 0 ? (
                <Chip size="small" label="OK" variant="outlined" />
              ) : (
                <Typography sx={{ fontSize: 12, color: 'error.main' }}>
                  {row.problems.join('; ')}
                </Typography>
              ),
          },
        ]}
      />
    </Stack>
  );
}

function ValidationResult({ result }: { result: UserDirectoryPreview }) {
  const [filter, setFilter] = useState<ResultFilter>('all');
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const warnings = result.rows.filter((row) => row.warnings.length > 0).length;
  const chips: Array<[ResultFilter, string, number, 'success' | 'warning' | 'error' | 'default']> =
    [
      ['all', 'All rows', result.rows.length, 'default'],
      ['new', 'New people', result.summary.newPeople, 'success'],
      ['update', 'Changes', result.summary.updated, 'warning'],
      ['unchanged', 'No change', result.summary.unchanged, 'default'],
      ['warnings', 'Warnings', warnings, 'warning'],
      ['errors', 'Errors (skipped)', result.summary.errors, 'error'],
      ['not_in_file', 'Not in this file', result.summary.notInFile, 'default'],
    ];
  const rows = result.rows.filter(
    (row) =>
      (filter === 'all' ||
        row.action === filter ||
        (filter === 'warnings' && row.warnings.length > 0)) &&
      matches(query, row.employeeId, row.fullName, row.userId, row.email, row.departmentName),
  );
  return (
    <Stack spacing={1.25} data-testid="users-csv-validation">
      <Alert severity={result.summary.errors > 0 || warnings > 0 ? 'warning' : 'success'}>
        Importing <b>{result.fileName}</b> will add <b>{result.summary.newPeople}</b> new{' '}
        {result.summary.newPeople === 1 ? 'person' : 'people'} (attendance counted from{' '}
        <b>{shortDate(result.countFrom)}</b>), change <b>{result.summary.updated}</b>
        {result.summary.reactivated > 0 && ` (${result.summary.reactivated} made active again)`} and
        leave <b>{result.summary.unchanged}</b> as they are.
        {result.summary.errors > 0 && ` ${result.summary.errors} rows have errors and are skipped.`}
        {result.unresolvedApproverNames.length > 0 &&
          ` Approver names not found: ${result.unresolvedApproverNames.join(', ')}.`}
      </Alert>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75 }}>
        {chips.map(([value, label, count, color]) => (
          <Chip
            key={value}
            data-testid={`users-filter-${value}`}
            label={`${label} · ${count}`}
            color={filter === value ? (color === 'default' ? 'primary' : color) : 'default'}
            variant={filter === value ? 'filled' : 'outlined'}
            onClick={() => setFilter(value)}
          />
        ))}
      </Stack>
      {filter !== 'errors' && (
        <TextField
          size="small"
          placeholder="Search Emp ID, name, user ID, mail or department"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          sx={{ maxWidth: 420 }}
        />
      )}
      {filter === 'errors' ? (
        <PagedTable
          testId="users-validation-errors"
          rows={result.errors}
          rowKey={(row) => `${row.rowNumber}`}
          columns={[
            { label: 'Row', render: (row) => row.rowNumber },
            { label: 'Emp ID', render: (row) => row.employeeId || '—' },
            { label: 'Problem', render: (row) => row.reason },
          ]}
        />
      ) : filter === 'not_in_file' ? (
        <>
          <Muted>
            These users.csv people are in Gnomon but not in this file. The import leaves them as
            they are; set them inactive from People if they have left.
          </Muted>
          <PagedTable
            testId="users-validation-missing"
            rows={result.notInFile.filter((row) =>
              matches(query, row.employeeCode, row.name, row.departmentName),
            )}
            rowKey={(row) => row.id}
            columns={[
              { label: 'Emp ID', render: (row) => row.employeeCode },
              { label: 'Name', render: (row) => row.name },
              { label: 'Department', render: (row) => row.departmentName ?? '—' },
              { label: 'In Gnomon since', render: (row) => shortDate(row.addedOn) },
              { label: 'Last users.csv update', render: (row) => shortDate(row.lastImportedOn) },
            ]}
          />
        </>
      ) : (
        <PagedTable
          testId="users-validation-table"
          rows={rows}
          rowKey={(row) => String(row.rowNumber)}
          columns={[
            { label: 'Row', render: (row) => row.rowNumber },
            {
              label: 'Result',
              render: (row) => (
                <Chip
                  size="small"
                  data-testid={`users-result-${row.employeeId}`}
                  label={userDirectoryRowActionLabels[row.action]}
                  color={actionColor[row.action]}
                  variant={row.action === 'unchanged' ? 'outlined' : 'filled'}
                />
              ),
            },
            { label: 'Emp ID', render: (row) => row.employeeId },
            { label: 'Person', width: 220, render: (row) => <PersonCell row={row} /> },
            {
              label: 'Department · Designation',
              width: 180,
              render: (row) => (
                <>
                  {row.departmentName}
                  <Muted>{row.designation}</Muted>
                </>
              ),
            },
            { label: 'Dates', width: 200, render: (row) => <DatesCell row={row} /> },
            { label: 'What changes', width: 280, render: (row) => <DetailsCell row={row} /> },
          ]}
        />
      )}
    </Stack>
  );
}

/**
 * users.csv upload: an instant preview of the file, Validate (who is new, who
 * exists, what changes, from which day new people are counted), then import.
 */
export function UserDirectoryImport() {
  const preferences = useApprovalPreferences();
  const today = useMemo(() => todayWorkDate(), []);
  const earliest = useMemo(() => shiftDate(today, -MAX_BACKFILL_DAYS), [today]);
  const [file, setFile] = useState<File | null>(null);
  const [local, setLocal] = useState<UsersCsvPreview | null>(null);
  const [readError, setReadError] = useState('');
  const [countFrom, setCountFrom] = useState(today);
  const [validation, setValidation] = useState<UserDirectoryPreview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [imported, setImported] = useState<UserDirectoryImportResponse | null>(null);
  const [actionError, setActionError] = useState('');

  const countFromValid = countFrom >= earliest && countFrom <= today;
  const blocked = !file || !local || local.missingColumns.length > 0;

  const choose = async (next: File | null) => {
    setFile(next);
    setLocal(null);
    setValidation(null);
    setImported(null);
    setReadError('');
    setActionError('');
    if (!next) return;
    try {
      setLocal(previewUsersCsv(await next.text()));
    } catch {
      setReadError(`${next.name} could not be read.`);
    }
  };

  const validate = async () => {
    if (!file) return;
    setActionError('');
    try {
      setValidation(await preferences.validate(file, countFrom));
    } catch (error) {
      setActionError(errorMessage(error));
    }
  };

  const runImport = async () => {
    if (!file) return;
    setActionError('');
    try {
      const result = await preferences.upload(file, countFrom);
      setImported(result);
      setConfirming(false);
      setFile(null);
      setLocal(null);
      setValidation(null);
    } catch (error) {
      setConfirming(false);
      setActionError(errorMessage(error));
    }
  };

  return (
    <Card sx={{ boxShadow: 'none' }}>
      <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
        <Stack spacing={2}>
          <Stack spacing={1.75}>
            <Box>
              <Typography sx={{ fontSize: 15, fontWeight: 800 }}>User directory CSV</Typography>
              <Typography sx={{ mt: 0.35, color: 'text.secondary', fontSize: 11.5 }}>
                Choose users.csv to preview it, Validate to see who is new and what changes, then
                import. Columns: {USERS_CSV_COLUMNS.join(', ')}.
              </Typography>
            </Box>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              sx={{ gap: 1, alignItems: { sm: 'center' }, flexWrap: 'wrap' }}
            >
              <Button component="label" variant="outlined" startIcon={<UploadCloud size={16} />}>
                {file?.name ?? 'Choose users.csv'}
                <input
                  hidden
                  type="file"
                  accept=".csv,text/csv"
                  data-testid="users-csv-file"
                  onChange={(event) => {
                    void choose(event.target.files?.[0] ?? null);
                    event.target.value = '';
                  }}
                />
              </Button>
              <TextField
                size="small"
                type="date"
                label="New people counted from"
                value={countFrom}
                onChange={(event) => {
                  setCountFrom(event.target.value);
                  setValidation(null);
                }}
                error={!countFromValid}
                slotProps={{
                  inputLabel: { shrink: true },
                  htmlInput: { min: earliest, max: today, 'data-testid': 'users-count-from' },
                }}
                sx={{ width: 210 }}
              />
              <Button
                variant="outlined"
                data-testid="users-validate"
                disabled={blocked || !countFromValid || preferences.isValidating}
                startIcon={
                  preferences.isValidating ? (
                    <CircularProgress size={15} color="inherit" />
                  ) : (
                    <ShieldCheck size={16} />
                  )
                }
                onClick={() => void validate()}
              >
                {preferences.isValidating ? 'Validating…' : 'Validate'}
              </Button>
              <Button
                variant="contained"
                data-testid="users-import"
                disabled={!validation || blocked || preferences.isUploading}
                startIcon={<UsersRound size={16} />}
                onClick={() => setConfirming(true)}
              >
                {validation
                  ? `Import: ${validation.summary.newPeople} new, ${validation.summary.updated} changed`
                  : 'Import'}
              </Button>
            </Stack>
          </Stack>
          {!countFromValid && (
            <Alert severity="error">
              New people can be counted from today or up to {MAX_BACKFILL_DAYS} days back (
              {shortDate(earliest)} – {shortDate(today)}).
            </Alert>
          )}
          {countFrom < today && countFromValid && (
            <Muted>
              New people get their attendance counted from {shortDate(countFrom)}: days without
              punches or leave since then will show as LOP.
            </Muted>
          )}
          {readError && <Alert severity="error">{readError}</Alert>}
          {actionError && <Alert severity="error">{actionError}</Alert>}
          {imported && (
            <Alert
              severity={imported.unresolvedApproverNames.length > 0 ? 'warning' : 'success'}
              onClose={() => setImported(null)}
              data-testid="users-import-result"
            >
              {imported.fileName}: {imported.createdEmployees} added (counted from{' '}
              {shortDate(imported.countFrom ?? today)}), {imported.updatedEmployees} updated,{' '}
              {imported.attendanceIdentitiesLinked} linked to door identities,{' '}
              {imported.usersWithoutAttendanceIdentity} without a door identity.
              {imported.errors.length > 0 && ` ${imported.errors.length} rows skipped.`}
              {imported.unresolvedApproverNames.length > 0 &&
                ` Approver names requiring setup: ${imported.unresolvedApproverNames.join(', ')}.`}
            </Alert>
          )}
          {validation ? (
            <ValidationResult result={validation} />
          ) : (
            local && file && <LocalPreview preview={local} fileName={file.name} />
          )}
        </Stack>
      </CardContent>
      <ConfirmDialog
        open={confirming}
        title="Import users.csv?"
        confirmLabel="Import"
        busy={preferences.isUploading}
        onConfirm={() => void runImport()}
        onCancel={() => setConfirming(false)}
      >
        {validation && (
          <>
            <span>
              Add <b>{validation.summary.newPeople}</b> new people, counted from{' '}
              <b>{shortDate(validation.countFrom)}</b>.
            </span>
            <span>
              Update <b>{validation.summary.updated}</b> people
              {validation.summary.reactivated > 0 &&
                ` (${validation.summary.reactivated} made active again)`}
              ; {validation.summary.unchanged} stay as they are.
            </span>
            {validation.summary.errors > 0 && (
              <span>{validation.summary.errors} rows with errors are skipped.</span>
            )}
          </>
        )}
      </ConfirmDialog>
    </Card>
  );
}
