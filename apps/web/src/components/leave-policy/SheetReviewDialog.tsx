import {
  employmentTypeLabels,
  leaveSheetFieldLabels,
  probationStatusLabels,
  type EmploymentType,
  type LeaveSheetField,
  type LeaveSheetResult,
  type LeaveSheetRow,
  type ProbationStatus,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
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
import { ArrowRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { useLeavePolicyAdministration } from '../../lib/leave-policy';
import { formatDays } from './grid-tools';

const balanceFields = new Set<LeaveSheetField>(['casual', 'earned', 'comp_off']);

export function formatSheetValue(field: LeaveSheetField, value: string | number | null): string {
  if (value === null) return balanceFields.has(field) ? 'Not set' : '—';
  if (field === 'employmentType') return employmentTypeLabels[value as EmploymentType] ?? value;
  if (field === 'probationStatus') return probationStatusLabels[value as ProbationStatus] ?? value;
  if (typeof value === 'number') return `${formatDays(value)} days`;
  return value;
}

/**
 * Previews grid edits or an imported CSV on the server, then applies them.
 * Nothing changes until "Apply".
 */
export function SheetReviewDialog({
  open,
  title,
  rows,
  year,
  defaultReason,
  readErrors = [],
  onClose,
  onApplied,
}: {
  open: boolean;
  title: string;
  rows: readonly LeaveSheetRow[];
  year: number;
  defaultReason: string;
  /** Problems found while reading a file, shown with the server's. */
  readErrors?: ReadonlyArray<{ line?: number; message: string }>;
  onClose: () => void;
  onApplied: (message: string) => void;
}) {
  const { applySheet } = useLeavePolicyAdministration();
  const [preview, setPreview] = useState<LeaveSheetResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [reason, setReason] = useState(defaultReason);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setPreviewError(null);
    setReason(defaultReason);
    applySheet.reset();
    if (rows.length === 0) return;
    let live = true;
    applySheet
      .mutateAsync({ rows: [...rows], year, dryRun: true })
      .then((result) => live && setPreview(result))
      .catch((error: Error) => live && setPreviewError(error.message));
    return () => {
      live = false;
    };
    // Preview once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const changesBalances = preview?.changes.some((change) => balanceFields.has(change.field));
  const errors = [
    ...readErrors.map((error) => ({ ...error, name: undefined, employeeCode: undefined })),
    ...(preview?.errors ?? []),
  ].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  const fieldCounts = useMemo(() => {
    const counts = new Map<LeaveSheetField, number>();
    for (const change of preview?.changes ?? []) {
      counts.set(change.field, (counts.get(change.field) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [preview]);
  const showLines = rows.some((row) => row.line !== undefined);
  const canApply =
    Boolean(preview?.changes.length) &&
    (!changesBalances || reason.trim().length >= 5) &&
    !applySheet.isPending;

  const apply = async () => {
    const result = await applySheet.mutateAsync({
      rows: [...rows],
      year,
      reason: reason.trim() || undefined,
      dryRun: false,
    });
    onApplied(
      `Saved ${result.changes.length} change${result.changes.length === 1 ? '' : 's'} for ${result.people} ${
        result.people === 1 ? 'person' : 'people'
      }${result.errors.length ? `; ${result.errors.length} row(s) skipped` : ''}.`,
    );
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={applySheet.isPending ? undefined : onClose}
      fullWidth
      maxWidth="md"
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogContent dividers>
        {previewError && <Alert severity="error">{previewError}</Alert>}
        {rows.length === 0 && errors.length === 0 && (
          <Alert severity="info">There is nothing to change.</Alert>
        )}
        {!preview && !previewError && rows.length > 0 && (
          <Box sx={{ py: 5, display: 'grid', placeItems: 'center' }}>
            <CircularProgress size={28} aria-label="Checking changes" />
          </Box>
        )}
        {(preview || (rows.length === 0 && errors.length > 0)) && (
          <Stack spacing={2}>
            {preview && (
              <Alert severity={preview.changes.length ? 'info' : 'success'}>
                {preview.changes.length
                  ? `${preview.changes.length} change${preview.changes.length === 1 ? '' : 's'} for ${preview.people} ${
                      preview.people === 1 ? 'person' : 'people'
                    }.`
                  : 'Everything already matches — nothing to change.'}
                {preview.unchanged ? ` ${preview.unchanged} already up to date.` : ''}
                {errors.length ? ` ${errors.length} row(s) will be skipped.` : ''}
              </Alert>
            )}
            {fieldCounts.length > 0 && (
              <Stack direction="row" sx={{ gap: 0.75, flexWrap: 'wrap' }}>
                {fieldCounts.map(([field, count]) => (
                  <Chip
                    key={field}
                    size="small"
                    variant="outlined"
                    label={`${leaveSheetFieldLabels[field]}: ${count}`}
                  />
                ))}
              </Stack>
            )}
            {preview && preview.changes.length > 0 && (
              <TableContainer
                sx={{ maxHeight: 360, border: '1px solid var(--g-border)', borderRadius: '12px' }}
              >
                <Table size="small" stickyHeader aria-label="Changes to apply">
                  <TableHead>
                    <TableRow>
                      {showLines && <TableCell>Line</TableCell>}
                      <TableCell>Employee</TableCell>
                      <TableCell>Field</TableCell>
                      <TableCell>Change</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {preview.changes.map((change) => (
                      <TableRow key={`${change.employeeId}-${change.field}`}>
                        {showLines && <TableCell>{change.line ?? ''}</TableCell>}
                        <TableCell>
                          <Typography sx={{ fontSize: 12.5, fontWeight: 650 }}>
                            {change.name}
                          </Typography>
                          <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>
                            {change.employeeCode}
                          </Typography>
                        </TableCell>
                        <TableCell sx={{ fontSize: 12.5 }}>
                          {leaveSheetFieldLabels[change.field]}
                        </TableCell>
                        <TableCell>
                          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
                            <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                              {formatSheetValue(change.field, change.from)}
                            </Typography>
                            <ArrowRight size={13} />
                            <Typography sx={{ fontSize: 12.5, fontWeight: 700 }}>
                              {formatSheetValue(change.field, change.to)}
                            </Typography>
                          </Stack>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
            {errors.length > 0 && (
              <Alert severity="warning">
                <Typography sx={{ fontSize: 13, fontWeight: 700, mb: 0.5 }}>
                  Skipped ({errors.length})
                </Typography>
                <Box component="ul" sx={{ m: 0, pl: 2, maxHeight: 160, overflow: 'auto' }}>
                  {errors.map((error, position) => (
                    <li key={position}>
                      <Typography sx={{ fontSize: 12.5 }}>
                        {error.line ? `Line ${error.line}: ` : ''}
                        {error.name ? `${error.name} — ` : ''}
                        {error.message}
                      </Typography>
                    </li>
                  ))}
                </Box>
              </Alert>
            )}
            {changesBalances && (
              <TextField
                label="Reason for the balance changes"
                helperText="Shown to each person in their notification and balance history."
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                error={reason.trim().length < 5}
                size="small"
                fullWidth
              />
            )}
            {applySheet.isError && preview && (
              <Alert severity="error">{applySheet.error.message}</Alert>
            )}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose} disabled={applySheet.isPending}>
          Cancel
        </Button>
        <Button variant="contained" disabled={!canApply} onClick={() => void apply()}>
          {applySheet.isPending && preview
            ? 'Saving…'
            : `Apply ${preview?.changes.length ?? ''} change${preview?.changes.length === 1 ? '' : 's'}`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
