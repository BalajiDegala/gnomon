import { describeAttendanceSources, type AttendanceSources } from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  Stack,
  Switch,
  Typography,
} from '@mui/material';
import { Fingerprint, Save } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useAttendanceSources } from '../lib/attendance-sources';
import { currentIndiaWorkDate } from '../lib/timesheets';

function longDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** What the day's status rests on with these sources. */
function decidedBy(sources: AttendanceSources): string {
  if (sources.biometric) {
    return 'Office days are decided by biometric punches (in and out, 9 h).';
  }
  if (sources.accessCard) {
    return 'Office days are decided by access-card punches (entry and exit, 9 h).';
  }
  return 'Every day is decided by the website timecard (Start and Stop, 9 h), office or home.';
}

/**
 * Administration → Attendance sources: turn biometric and/or access-card punches
 * off, so attendance no longer relies on them. A change applies from today;
 * earlier days keep the rule they had.
 */
export function AttendanceSourcesSection({ onSaved }: { onSaved: (message: string) => void }) {
  const sources = useAttendanceSources();
  const saved = sources.current;
  const [form, setForm] = useState<AttendanceSources>(saved);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (sources.data) setForm(sources.data.current);
  }, [sources.data]);

  if (sources.isLoading) return <CircularProgress size={22} />;

  const readOnly = !sources.canManage;
  const dirty = form.biometric !== saved.biometric || form.accessCard !== saved.accessCard;
  const today = currentIndiaWorkDate();
  const history = [...(sources.data?.periods ?? [])].reverse();

  const save = async () => {
    setConfirming(false);
    try {
      const result = await sources.save(form);
      onSaved(
        `Attendance sources saved: ${describeAttendanceSources(result.current)} from today. ` +
          `${result.recalculated} ${result.recalculated === 1 ? 'day' : 'days'} of today recalculated.`,
      );
    } catch {
      // Shown below.
    }
  };

  const toggle = (key: keyof AttendanceSources, label: string, help: string) => (
    <FormControlLabel
      sx={{ alignItems: 'flex-start', m: 0, gap: 1 }}
      control={
        <Switch
          checked={form[key]}
          disabled={readOnly}
          onChange={(event) => setForm({ ...form, [key]: event.target.checked })}
          slotProps={{ input: { 'aria-label': label } }}
          sx={{ mt: -0.5 }}
        />
      }
      label={
        <Box>
          <Typography sx={{ fontSize: 13.5, fontWeight: 700 }}>
            {label}{' '}
            <Typography
              component="span"
              sx={{
                fontSize: 12,
                fontWeight: 700,
                color: form[key] ? 'success.main' : 'text.secondary',
              }}
            >
              {form[key] ? 'Used' : 'Not used'}
            </Typography>
          </Typography>
          <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>{help}</Typography>
        </Box>
      }
    />
  );

  return (
    <Card sx={{ boxShadow: 'none' }} data-testid="attendance-sources">
      <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
        <Stack direction="row" sx={{ gap: 1.5, alignItems: 'flex-start' }}>
          <Box
            sx={{
              width: 38,
              height: 38,
              flex: '0 0 auto',
              display: 'grid',
              placeItems: 'center',
              borderRadius: '10px',
              bgcolor: 'var(--g-accent-soft)',
              color: 'primary.dark',
            }}
          >
            <Fingerprint size={18} />
          </Box>
          <Box>
            <Typography sx={{ mt: 0.5, color: 'text.secondary', fontSize: 11.5, maxWidth: 720 }}>
              Choose which punches count towards attendance. A source that is not used is still
              imported and kept, but ignored: its missing punches are not flagged and it does not
              decide anyone’s status. Turn it back on later and its punches count again.
            </Typography>
          </Box>
        </Stack>

        <Stack spacing={2.5} sx={{ mt: 2.5 }}>
          <Stack spacing={1.75}>
            {toggle(
              'biometric',
              'Biometric',
              'Fingerprint or face punches from the biometric machines.',
            )}
            {toggle(
              'accessCard',
              'Access card',
              'Door entry and exit swipes from the access-card system.',
            )}
          </Stack>

          <Alert severity={form.biometric || form.accessCard ? 'info' : 'warning'}>
            <Typography sx={{ fontSize: 13, fontWeight: 700 }}>{decidedBy(form)}</Typography>
            <Typography sx={{ fontSize: 12.5 }}>
              {form.biometric || form.accessCard
                ? 'Work from home is always decided by the website timecard.'
                : 'Everyone must Start and Stop their timecard on the website, also in the office. Missing Start or Stop shows in Needs your attention.'}
            </Typography>
          </Alert>

          {dirty && (
            <Alert severity="warning">
              Applies from today ({longDate(today)}). Today is recalculated for everyone; earlier
              days keep the rule they had, even if they are recalculated later.
            </Alert>
          )}

          {sources.error && <Alert severity="error">{sources.error.message}</Alert>}

          {!readOnly && (
            <Stack direction="row" sx={{ gap: 1, justifyContent: 'flex-end' }}>
              <Button color="inherit" disabled={!dirty} onClick={() => setForm(saved)}>
                Cancel
              </Button>
              <Button
                variant="contained"
                startIcon={sources.isSaving ? <CircularProgress size={14} /> : <Save size={15} />}
                disabled={!dirty || sources.isSaving}
                onClick={() => setConfirming(true)}
              >
                Save
              </Button>
            </Stack>
          )}

          <Divider />

          <Box>
            <Typography sx={{ fontSize: 13.5, fontWeight: 800, mb: 1 }}>History</Typography>
            <Stack spacing={0.75} data-testid="attendance-sources-history">
              {history.map((period) => (
                <Typography key={period.from} sx={{ fontSize: 12.5 }}>
                  <strong>From {longDate(period.from)}:</strong> {describeAttendanceSources(period)}
                  <Typography component="span" sx={{ fontSize: 12, color: 'text.secondary' }}>
                    {period.changedByName ? ` · changed by ${period.changedByName}` : ''}
                    {period.changedAt ? ` on ${new Date(period.changedAt).toLocaleString()}` : ''}
                  </Typography>
                </Typography>
              ))}
              <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                {history.length ? 'Before that' : 'Always so far'}: biometric and access card
              </Typography>
            </Stack>
          </Box>
        </Stack>
      </CardContent>

      <Dialog open={confirming} onClose={() => setConfirming(false)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontWeight: 800 }}>Change attendance sources?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14 }}>
            From today: <strong>{describeAttendanceSources(form)}</strong>.
          </Typography>
          <Typography sx={{ fontSize: 13, color: 'text.secondary', mt: 1 }}>
            {decidedBy(form)} Today is recalculated for everyone now; earlier days do not change.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button variant="contained" onClick={() => void save()}>
            Change from today
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
