import {
  attendanceOverrideLabels,
  attendanceStatusLabels,
  type AttendanceDayDto,
  type AttendanceOverrideStatus,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Divider,
  Drawer,
  IconButton,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { BellRing, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { useAttendanceActions, useAttendanceDay } from '../../lib/attendance-details';
import {
  formatMinutes,
  formatTime,
  formatWorkDate,
  humanize,
  rowFlags,
  attendanceFlagLabels,
  shiftDate,
  todayWorkDate,
} from '../../lib/attendance-view';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box>
      <Typography
        sx={{
          fontSize: 11,
          fontWeight: 800,
          letterSpacing: '0.06em',
          textTransform: 'uppercase',
          color: 'text.secondary',
          mb: 0.75,
        }}
      >
        {title}
      </Typography>
      {children}
    </Box>
  );
}

function Line({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <Stack direction="row" sx={{ justifyContent: 'space-between', gap: 2, py: 0.35 }}>
      <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>{left}</Typography>
      <Typography sx={{ fontSize: 12.5, fontWeight: 700, textAlign: 'right' }}>{right}</Typography>
    </Stack>
  );
}

const punchLabels: Record<string, string> = {
  in: 'In',
  out: 'Out',
  entry: 'Entry',
  exit: 'Exit',
};

function Correction({ day }: { day: AttendanceDayDto }) {
  const { override } = useAttendanceActions();
  const [status, setStatus] = useState<AttendanceOverrideStatus | 'clear' | null>(null);
  const [reason, setReason] = useState('');
  const valid = status !== null && reason.trim().length >= 3;
  return (
    <Section title="Correct this day">
      <Stack sx={{ gap: 1 }}>
        <ToggleButtonGroup
          exclusive
          size="small"
          value={status}
          onChange={(_event, value: AttendanceOverrideStatus | 'clear' | null) => setStatus(value)}
          aria-label="Correct the day as"
          sx={{ flexWrap: 'wrap', '& .MuiToggleButton-root': { px: 1.5, borderRadius: '10px' } }}
        >
          {(Object.keys(attendanceOverrideLabels) as AttendanceOverrideStatus[]).map((value) => (
            <ToggleButton key={value} value={value} data-testid={`override-${value}`}>
              {attendanceOverrideLabels[value]}
            </ToggleButton>
          ))}
          {day.override && (
            <ToggleButton value="clear" data-testid="override-clear">
              Undo correction
            </ToggleButton>
          )}
        </ToggleButtonGroup>
        <TextField
          size="small"
          label="Reason (recorded)"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          multiline
          minRows={2}
          slotProps={{ htmlInput: { maxLength: 300, 'data-testid': 'override-reason' } }}
        />
        {override.error && <Alert severity="error">{override.error.message}</Alert>}
        <Button
          variant="contained"
          disabled={!valid || override.isPending}
          data-testid="override-save"
          onClick={() =>
            status &&
            override.mutate(
              {
                employeeId: day.employee.id,
                workDate: day.workDate,
                status,
                reason: reason.trim(),
              },
              {
                onSuccess: () => {
                  setStatus(null);
                  setReason('');
                },
              },
            )
          }
          sx={{ alignSelf: 'flex-start', borderRadius: '10px', boxShadow: 'none' }}
        >
          {status === 'clear' ? 'Undo correction' : 'Save correction'}
        </Button>
      </Stack>
    </Section>
  );
}

/** Everything about one person's day, with HR corrections and a reminder. */
export function AttendanceDayDrawer({
  target,
  onClose,
  onMove,
}: {
  target: { employeeId: string; workDate: string } | null;
  onClose: () => void;
  onMove: (workDate: string) => void;
}) {
  const day = useAttendanceDay(target);
  const { remind } = useAttendanceActions();
  const resetRemind = remind.reset;
  useEffect(() => resetRemind(), [resetRemind, target?.employeeId, target?.workDate]);
  const data = day.data;
  const row = data?.row ?? null;
  const flags = row ? [...rowFlags(row)] : [];
  const today = todayWorkDate();

  return (
    <Drawer
      anchor="right"
      open={Boolean(target)}
      onClose={onClose}
      slotProps={{
        paper: {
          'data-testid': 'attendance-day-drawer',
          sx: { width: { xs: '100%', sm: 440 }, bgcolor: 'var(--g-base)' },
        } as object,
      }}
    >
      <Stack sx={{ p: 2.5, gap: 2 }}>
        <Stack direction="row" sx={{ alignItems: 'flex-start', gap: 1 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography noWrap sx={{ fontSize: 18, fontWeight: 850 }}>
              {data?.employee.displayName ?? 'Loading…'}
            </Typography>
            <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
              {data?.employee.employeeCode}
              {data?.employee.departmentName ? ` · ${data.employee.departmentName}` : ''}
            </Typography>
          </Box>
          <IconButton aria-label="Close" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </Stack>
        {target && (
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            <IconButton
              size="small"
              aria-label="Previous day"
              onClick={() => onMove(shiftDate(target.workDate, -1))}
            >
              <ChevronLeft size={18} />
            </IconButton>
            <Typography sx={{ fontWeight: 800, flex: 1, textAlign: 'center' }}>
              {formatWorkDate(target.workDate)}
            </Typography>
            <IconButton
              size="small"
              aria-label="Next day"
              disabled={target.workDate >= today}
              onClick={() => onMove(shiftDate(target.workDate, 1))}
            >
              <ChevronRight size={18} />
            </IconButton>
          </Stack>
        )}
        <Divider />

        {day.isLoading && (
          <Box sx={{ py: 6, display: 'grid', placeItems: 'center' }}>
            <CircularProgress size={28} aria-label="Loading the day" />
          </Box>
        )}
        {day.error && <Alert severity="error">{day.error.message}</Alert>}

        {data && (
          <>
            <Section title="Result">
              {row ? (
                <>
                  <Line
                    left="Attendance"
                    right={
                      <span data-testid="day-status">
                        {data.override
                          ? `${attendanceOverrideLabels[data.override.status]} (corrected by HR)`
                          : attendanceStatusLabels[row.status]}
                      </span>
                    }
                  />
                  <Line left="Payable" right={formatMinutes(row.payableMinutes)} />
                  <Line
                    left="Shift"
                    right={
                      row.workContext.shiftName
                        ? `${row.workContext.shiftName} (${row.workContext.shiftStartTime ?? '?'}–${row.workContext.shiftEndTime ?? '?'})`
                        : '—'
                    }
                  />
                  <Line
                    left="First in / last out"
                    right={`${formatTime(row.attendanceStart ?? null)} – ${formatTime(row.attendanceEnd ?? null)}`}
                  />
                  {(row.lateMinutes ?? 0) > 0 && (
                    <Line left="Late by" right={formatMinutes(row.lateMinutes ?? 0)} />
                  )}
                  {(row.earlyMinutes ?? 0) > 0 && (
                    <Line left="Left early by" right={formatMinutes(row.earlyMinutes ?? 0)} />
                  )}
                  {flags.length > 0 && (
                    <Line
                      left="Issues"
                      right={flags.map((flag) => attendanceFlagLabels[flag]).join(', ')}
                    />
                  )}
                  {row.anomalies.length > 0 && (
                    <Line left="Notes" right={row.anomalies.map(humanize).join(', ')} />
                  )}
                </>
              ) : (
                <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                  No attendance record for this day (week off, not counted, or no data yet).
                </Typography>
              )}
              {data.override && (
                <Alert severity="info" sx={{ mt: 1 }}>
                  Marked {attendanceOverrideLabels[data.override.status]} by {data.override.byName}{' '}
                  on {new Date(data.override.at).toLocaleString('en-IN')}: “{data.override.reason}”
                </Alert>
              )}
            </Section>

            <Section title={`Punches (${data.punches.length})`}>
              {data.punches.length === 0 ? (
                <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                  No punches.
                </Typography>
              ) : (
                data.punches.map((punch, index) => (
                  <Line
                    key={`${punch.occurredAt}-${index}`}
                    left={`${punch.source === 'biometric' ? 'Biometric' : 'Access card'} · ${punchLabels[punch.eventType] ?? punch.eventType}`}
                    right={formatTime(punch.occurredAt)}
                  />
                ))
              )}
            </Section>

            <Section title={`Website timecard (${data.sessions.length})`}>
              {data.sessions.length === 0 ? (
                <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                  No sessions.
                </Typography>
              ) : (
                data.sessions.map((session) => (
                  <Line
                    key={session.startedAt}
                    left={`${humanize(session.status)}${session.workMode ? ` · ${session.workMode === 'home' ? 'WFH' : 'WFO'}` : ''}`}
                    right={`${formatTime(session.startedAt)} – ${formatTime(session.stoppedAt)}`}
                  />
                ))
              )}
            </Section>

            {(data.leave.length > 0 || data.regularisations.length > 0) && (
              <Section title="Requests">
                {data.leave.map((leave) => (
                  <Line
                    key={leave.id}
                    left={`Leave · ${humanize(leave.leaveType)} (${humanize(leave.dayPart)})`}
                    right={humanize(leave.status)}
                  />
                ))}
                {data.regularisations.map((request) => (
                  <Line
                    key={request.id}
                    left={`Regularisation · ${formatTime(request.requestedStart)} – ${formatTime(request.requestedEnd)}`}
                    right={humanize(request.status)}
                  />
                ))}
              </Section>
            )}

            {data.canOverride && (
              <Correction key={`${data.employee.id}:${data.workDate}`} day={data} />
            )}

            {data.canOverride && target && target.workDate < today && (
              <Section title="Ask the person">
                <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                  <Button
                    variant="outlined"
                    startIcon={<BellRing size={15} />}
                    disabled={remind.isPending}
                    data-testid="day-remind"
                    onClick={() =>
                      remind.mutate({
                        items: [{ employeeId: data.employee.id, workDate: data.workDate }],
                      })
                    }
                    sx={{ borderRadius: '10px' }}
                  >
                    Remind to explain this day
                  </Button>
                  {data.lastReminderAt && !remind.data && (
                    <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                      Last reminded {new Date(data.lastReminderAt).toLocaleString('en-IN')}
                    </Typography>
                  )}
                </Stack>
                {remind.data && (
                  <Alert severity={remind.data.days > 0 ? 'success' : 'info'} sx={{ mt: 1 }}>
                    {remind.data.days > 0
                      ? `Reminder sent${remind.data.emailed ? ' (and emailed)' : ''}.`
                      : 'Already reminded today.'}
                  </Alert>
                )}
                {remind.error && (
                  <Alert severity="error" sx={{ mt: 1 }}>
                    {remind.error.message}
                  </Alert>
                )}
              </Section>
            )}

            {data.overrideHistory.length > 0 && (
              <Section title="Correction history">
                {data.overrideHistory.map((entry, index) => (
                  <Box key={`${entry.at}-${index}`} sx={{ py: 0.5 }}>
                    <Typography sx={{ fontSize: 12.5, fontWeight: 700 }}>
                      {entry.status === 'cleared'
                        ? 'Correction undone'
                        : `Marked ${attendanceOverrideLabels[entry.status]}`}{' '}
                      · {entry.byName}
                    </Typography>
                    <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                      {new Date(entry.at).toLocaleString('en-IN')} · {entry.reason}
                    </Typography>
                  </Box>
                ))}
              </Section>
            )}
          </>
        )}
      </Stack>
    </Drawer>
  );
}
