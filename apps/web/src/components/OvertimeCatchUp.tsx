import {
  carryForwardStatusLabels,
  formatCompOffDays,
  formatMinutesAsHours,
  overtimeStatusLabels,
  type OvertimeDayDto,
} from '@gnomon/shared';
import { Alert, Box, Button, Card, CardContent, Chip, Stack, Typography } from '@mui/material';
import { Hourglass, Send } from 'lucide-react';
import { useState } from 'react';

import { useMyOvertime } from '../lib/overtime';
import { appViewPath } from '../navigation';

function longDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function statusLabel(day: OvertimeDayDto): string {
  if (day.status === 'approved' && day.autoGranted) return 'Granted';
  if (day.status === 'applied') return 'Waiting for approval';
  return overtimeStatusLabels[day.status];
}

/**
 * Catch-up: long days with comp off (and carry-forward) ready to send. One
 * click sends the comp off request to the leave approvers and, when the next
 * day was short, the carry-forward regularisation too.
 */
export function OvertimeCatchUp() {
  const overtime = useMyOvertime();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  if (overtime.items.length === 0) return null;
  const waiting = overtime.items.filter(
    (day) =>
      (day.status === 'not_requested' && day.earnedDays > 0) || day.carryStatus === 'available',
  ).length;

  const run = async (work: () => Promise<string>) => {
    setError('');
    setMessage('');
    try {
      setMessage(await work());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not be sent');
    }
  };

  return (
    <Card sx={{ boxShadow: 'none' }} data-testid="overtime-catch-up">
      <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
        <Stack direction="row" sx={{ gap: 1.5, alignItems: 'center', mb: 1.5 }}>
          <Box
            sx={{
              width: 34,
              height: 34,
              display: 'grid',
              placeItems: 'center',
              borderRadius: '10px',
              bgcolor: 'var(--g-accent-soft)',
              color: 'primary.dark',
            }}
          >
            <Hourglass size={17} />
          </Box>
          <Box>
            <Typography sx={{ fontSize: 15, fontWeight: 800 }}>Extra hours</Typography>
            <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
              {waiting
                ? `${waiting} ${waiting === 1 ? 'day is' : 'days are'} ready to send`
                : 'Nothing waiting'}{' '}
              · normal day {overtime.data?.normalDayHours ?? 9} h
            </Typography>
          </Box>
          <Button
            size="small"
            sx={{ ml: 'auto' }}
            onClick={() => {
              window.history.pushState({ view: 'comp-off' }, '', appViewPath('comp-off'));
              window.dispatchEvent(new PopStateEvent('popstate'));
            }}
          >
            All comp off
          </Button>
        </Stack>
        {message && (
          <Alert severity="success" sx={{ mb: 1.5 }}>
            {message}
          </Alert>
        )}
        {error && (
          <Alert severity="error" sx={{ mb: 1.5 }}>
            {error}
          </Alert>
        )}
        <Stack spacing={1.25}>
          {overtime.items.map((day) => {
            const canRequest =
              overtime.canRequest && day.status === 'not_requested' && day.earnedDays > 0;
            const carryReady = overtime.canSendCarry && day.carryStatus === 'available';
            return (
              <Box
                key={day.id}
                data-testid={`overtime-day-${day.workDate}`}
                sx={{
                  border: '1px solid',
                  borderColor: 'divider',
                  borderRadius: '12px',
                  p: 1.5,
                }}
              >
                <Stack
                  direction={{ xs: 'column', md: 'row' }}
                  sx={{ gap: 1.5, alignItems: { md: 'center' } }}
                >
                  <Box sx={{ flex: 1 }}>
                    <Typography sx={{ fontSize: 13.5, fontWeight: 800 }}>
                      {longDate(day.workDate)} · worked {formatMinutesAsHours(day.workedMinutes)}
                      {day.dayKind !== 'working' &&
                        ` (${day.dayKind === 'holiday' ? 'holiday' : 'day off'})`}
                    </Typography>
                    <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                      {formatMinutesAsHours(day.extraMinutes)} over the normal day
                      {day.earnedDays > 0 &&
                        ` · ${formatCompOffDays(day.grantedDays ?? day.requestedDays ?? day.earnedDays)} comp off`}
                    </Typography>
                    {day.carryMinutes > 0 && (
                      <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                        Carry-forward {formatMinutesAsHours(day.carryMinutes)} to{' '}
                        {longDate(day.carryDate)}
                        {day.nextDayMinutes !== null &&
                          day.carryUseMinutes > 0 &&
                          `: ${formatMinutesAsHours(day.nextDayMinutes)} worked + ${formatMinutesAsHours(day.carryUseMinutes)} = ${formatMinutesAsHours(day.nextDayMinutes + day.carryUseMinutes)}`}{' '}
                        · {carryForwardStatusLabels[day.carryStatus]}
                      </Typography>
                    )}
                  </Box>
                  {day.earnedDays > 0 && (
                    <Chip
                      size="small"
                      label={statusLabel(day)}
                      color={
                        day.status === 'rejected'
                          ? 'error'
                          : day.status === 'not_requested'
                            ? 'warning'
                            : day.status === 'applied'
                              ? 'info'
                              : 'success'
                      }
                      variant={day.status === 'not_requested' ? 'outlined' : 'filled'}
                      sx={{ fontWeight: 700 }}
                    />
                  )}
                  {canRequest && (
                    <Button
                      variant="contained"
                      size="small"
                      startIcon={<Send size={14} />}
                      disabled={overtime.isUpdating}
                      onClick={() =>
                        void run(async () => {
                          const result = await overtime.requestCompOff(day.workDate);
                          const sent = overtime.data?.requireApproval
                            ? 'Comp off request sent to your approver'
                            : 'Comp off added to your balance';
                          return result.carrySent
                            ? `${sent}, and the carry-forward sent for regularisation.`
                            : `${sent}.`;
                        })
                      }
                    >
                      {carryReady ? 'Send comp off & carry-forward' : 'Request comp off'}
                    </Button>
                  )}
                  {!canRequest && carryReady && (
                    <Button
                      variant="outlined"
                      size="small"
                      startIcon={<Send size={14} />}
                      disabled={overtime.isUpdating}
                      onClick={() =>
                        void run(async () => {
                          await overtime.sendCarry(day.workDate);
                          return 'Carry-forward sent for regularisation.';
                        })
                      }
                    >
                      Send carry-forward
                    </Button>
                  )}
                </Stack>
                {day.status === 'rejected' && day.decisions.at(-1)?.comment && (
                  <Typography sx={{ mt: 0.75, fontSize: 12, color: 'error.main' }}>
                    {day.decisions.at(-1)!.comment}
                  </Typography>
                )}
              </Box>
            );
          })}
        </Stack>
      </CardContent>
    </Card>
  );
}
