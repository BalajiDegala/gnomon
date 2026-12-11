import {
  carryForwardStatusLabels,
  formatCompOffDays,
  formatMinutesAsHours,
  overtimeStatusLabels,
  type OvertimeDayDto,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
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
import { Check, X } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../components/data-view/PageHeader';
import { useCompOffApprovals } from '../lib/overtime';

function Detail({ day }: { day: OvertimeDayDto }) {
  return (
    <>
      <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
        Worked {formatMinutesAsHours(day.workedMinutes)}
        {day.dayKind !== 'working' && ` (${day.dayKind === 'holiday' ? 'holiday' : 'day off'})`}
      </Typography>
      <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
        {formatMinutesAsHours(day.extraMinutes)} over the normal day
        {day.continuous ? ' · worked through 07:00' : ''}
        {day.carryMinutes > 0
          ? ` · carry-forward ${formatMinutesAsHours(day.carryMinutes)} (${carryForwardStatusLabels[day.carryStatus]})`
          : ''}
      </Typography>
    </>
  );
}

/**
 * Comp off requested from Catch-up for long days. They go to the same people
 * as the person's leave: Approver 1, then the Approver 2 pool when the
 * department uses two steps.
 */
export function CompOffApprovalsPage() {
  const approvals = useCompOffApprovals();
  const [rejecting, setRejecting] = useState<OvertimeDayDto | null>(null);
  const [comment, setComment] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const decide = async (day: OvertimeDayDto, decision: 'approved' | 'rejected', note = '') => {
    setError('');
    try {
      await approvals.decide(day.id, { decision, comment: note });
      setMessage(
        decision === 'approved'
          ? `Approved ${formatCompOffDays(day.requestedDays ?? day.earnedDays)} for ${day.employeeDisplayName}.`
          : `Rejected comp off for ${day.employeeDisplayName}.`,
      );
      setRejecting(null);
      setComment('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not be saved');
    }
  };

  return (
    <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 1440, mx: 'auto' }}>
      <PageHeader
        eyebrow="APPROVALS"
        title="Comp off approvals"
        meta={
          approvals.requests.length
            ? `${approvals.requests.length} waiting for you`
            : 'Nothing waiting'
        }
      />
      {message && <Alert severity="success">{message}</Alert>}
      {error && <Alert severity="error">{error}</Alert>}
      <Card sx={{ boxShadow: 'none' }} data-testid="comp-off-approvals">
        {approvals.isLoading ? (
          <Box sx={{ p: 4, display: 'grid', placeItems: 'center' }}>
            <CircularProgress size={24} />
          </Box>
        ) : approvals.requests.length === 0 ? (
          <Typography sx={{ p: 3, color: 'text.secondary' }}>
            No comp off requests are waiting for you.
          </Typography>
        ) : (
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Person</TableCell>
                  <TableCell>Day</TableCell>
                  <TableCell>Hours</TableCell>
                  <TableCell>Comp off</TableCell>
                  <TableCell>Step</TableCell>
                  <TableCell align="right">Decision</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {approvals.requests.map((day) => (
                  <TableRow key={day.id} data-testid={`comp-off-request-${day.employeeCode}`}>
                    <TableCell>
                      <Typography sx={{ fontSize: 13, fontWeight: 700 }}>
                        {day.employeeDisplayName}
                      </Typography>
                      <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                        {day.employeeCode}
                        {day.departmentName ? ` · ${day.departmentName}` : ''}
                      </Typography>
                    </TableCell>
                    <TableCell>{day.workDate}</TableCell>
                    <TableCell>
                      <Detail day={day} />
                    </TableCell>
                    <TableCell>{formatCompOffDays(day.requestedDays ?? day.earnedDays)}</TableCell>
                    <TableCell>
                      {day.approvalSteps === 2 ? `${Math.min(day.currentStep, 2)} of 2` : '1 of 1'}
                    </TableCell>
                    <TableCell align="right">
                      <Stack direction="row" sx={{ gap: 1, justifyContent: 'flex-end' }}>
                        <Button
                          size="small"
                          variant="contained"
                          startIcon={<Check size={14} />}
                          disabled={approvals.isDeciding}
                          onClick={() => void decide(day, 'approved')}
                        >
                          Approve
                        </Button>
                        <Button
                          size="small"
                          color="error"
                          variant="outlined"
                          startIcon={<X size={14} />}
                          disabled={approvals.isDeciding}
                          onClick={() => {
                            setRejecting(day);
                            setComment('');
                          }}
                        >
                          Reject
                        </Button>
                      </Stack>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Card>

      {approvals.history.length > 0 && (
        <Card sx={{ boxShadow: 'none' }}>
          <Typography sx={{ px: 2, pt: 2, fontSize: 14, fontWeight: 800 }}>
            Decided by you
          </Typography>
          <TableContainer>
            <Table size="small">
              <TableBody>
                {approvals.history.slice(0, 50).map((day) => (
                  <TableRow key={day.id}>
                    <TableCell>{day.employeeDisplayName}</TableCell>
                    <TableCell>{day.workDate}</TableCell>
                    <TableCell>
                      {formatCompOffDays(day.grantedDays ?? day.requestedDays ?? 0)}
                    </TableCell>
                    <TableCell>
                      <Chip size="small" label={overtimeStatusLabels[day.status]} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </Card>
      )}

      <Dialog open={rejecting !== null} onClose={() => setRejecting(null)} fullWidth maxWidth="xs">
        <DialogTitle>Reject comp off</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={2}
            label="Reason"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setRejecting(null)}>
            Cancel
          </Button>
          <Button
            color="error"
            variant="contained"
            disabled={comment.trim().length < 3 || approvals.isDeciding}
            onClick={() => rejecting && void decide(rejecting, 'rejected', comment.trim())}
          >
            Reject
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
