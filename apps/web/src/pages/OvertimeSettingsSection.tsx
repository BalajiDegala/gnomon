import {
  OvertimeSettingsSchema,
  defaultOvertimeSettings,
  formatCompOffDays,
  type OvertimeSettings,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  CircularProgress,
  Divider,
  FormControlLabel,
  IconButton,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { Hourglass, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { useOvertimeSettings } from '../lib/overtime';

const dayOptions = [0.5, 1, 1.5, 2, 2.5, 3];

/**
 * Overtime & comp off settings: the normal day, the comp-off steps,
 * carry-forward, and what admins may do on the Overtime page.
 */
export function OvertimeSettingsSection({ onSaved }: { onSaved: (message: string) => void }) {
  const overtime = useOvertimeSettings();
  const saved = overtime.data?.settings ?? defaultOvertimeSettings;
  const [form, setForm] = useState<OvertimeSettings>(saved);

  useEffect(() => {
    if (overtime.data) setForm(overtime.data.settings);
  }, [overtime.data]);

  const validation = useMemo(() => OvertimeSettingsSchema.safeParse(form), [form]);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const readOnly = !overtime.canManage;

  if (overtime.isLoading) return <CircularProgress size={22} />;

  const setStep = (index: number, patch: Partial<OvertimeSettings['steps'][number]>) =>
    setForm({
      ...form,
      steps: form.steps.map((step, position) =>
        position === index ? { ...step, ...patch } : step,
      ),
    });

  const save = async () => {
    if (!validation.success) return;
    try {
      await overtime.save(validation.data);
      onSaved('Overtime & comp off settings saved.');
    } catch {
      // Shown below.
    }
  };

  const check = (key: keyof OvertimeSettings, label: string, help: string) => (
    <FormControlLabel
      sx={{ alignItems: 'flex-start', m: 0 }}
      control={
        <Checkbox
          checked={Boolean(form[key])}
          disabled={readOnly}
          onChange={(event) => setForm({ ...form, [key]: event.target.checked })}
          sx={{ mt: -0.75 }}
        />
      }
      label={
        <Box>
          <Typography sx={{ fontSize: 13.5, fontWeight: 700 }}>{label}</Typography>
          <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>{help}</Typography>
        </Box>
      }
    />
  );

  return (
    <Card sx={{ boxShadow: 'none' }} data-testid="overtime-settings">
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
            <Hourglass size={18} />
          </Box>
          <Box>
            <Typography sx={{ fontSize: 15, fontWeight: 800 }}>Overtime & comp off</Typography>
            <Typography sx={{ mt: 0.35, color: 'text.secondary', fontSize: 11.5, maxWidth: 720 }}>
              A workday runs from 07:00 to 07:00. Hours beyond the normal day earn comp off in
              steps. When someone works through 07:00 without stopping, what is left after the last
              step carries to the next day only: it fills a short day and is dropped if that day
              already reaches the normal day.
            </Typography>
            {overtime.data?.updatedAt && (
              <Typography sx={{ mt: 0.5, color: 'text.secondary', fontSize: 11 }}>
                Last saved {new Date(overtime.data.updatedAt).toLocaleString()}
                {overtime.data.updatedByName ? ` by ${overtime.data.updatedByName}` : ''}
              </Typography>
            )}
          </Box>
        </Stack>

        {overtime.error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {overtime.error.message}
          </Alert>
        )}

        <Stack spacing={2.5} sx={{ mt: 2.5 }}>
          <TextField
            select
            size="small"
            label="Normal day length"
            value={form.normalDayHours}
            disabled={readOnly}
            onChange={(event) =>
              setForm({ ...form, normalDayHours: Number(event.target.value) as 8 | 9 })
            }
            sx={{ maxWidth: 220 }}
            slotProps={{ htmlInput: { 'data-testid': 'normal-day' } }}
          >
            <MenuItem value={8}>8 hours</MenuItem>
            <MenuItem value={9}>9 hours</MenuItem>
          </TextField>

          <Box>
            <Typography sx={{ fontSize: 13.5, fontWeight: 800 }}>Comp-off steps</Typography>
            <Typography sx={{ fontSize: 12, color: 'text.secondary', mb: 1 }}>
              Extra hours over the normal day, and the comp off each step gives. The highest step
              reached counts.
            </Typography>
            <Stack spacing={1}>
              {form.steps.map((step, index) => (
                <Stack
                  key={index}
                  direction="row"
                  sx={{ gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }}
                  data-testid={`step-${index}`}
                >
                  <TextField
                    size="small"
                    type="number"
                    label="Extra hours"
                    value={step.extraHours}
                    disabled={readOnly}
                    onChange={(event) => setStep(index, { extraHours: Number(event.target.value) })}
                    sx={{ width: 130 }}
                    slotProps={{ htmlInput: { min: 0.25, max: 23, step: 0.25 } }}
                  />
                  <TextField
                    select
                    size="small"
                    label="Comp off"
                    value={step.days}
                    disabled={readOnly}
                    onChange={(event) => setStep(index, { days: Number(event.target.value) })}
                    sx={{ width: 140 }}
                  >
                    {dayOptions.map((days) => (
                      <MenuItem key={days} value={days}>
                        {formatCompOffDays(days)}
                      </MenuItem>
                    ))}
                  </TextField>
                  <Typography sx={{ fontSize: 12.5, color: 'text.secondary', minWidth: 150 }}>
                    = {form.normalDayHours + step.extraHours} h worked in the day
                  </Typography>
                  {!readOnly && (
                    <IconButton
                      size="small"
                      aria-label="Remove step"
                      disabled={form.steps.length === 1}
                      onClick={() =>
                        setForm({
                          ...form,
                          steps: form.steps.filter((_step, position) => position !== index),
                        })
                      }
                    >
                      <Trash2 size={15} />
                    </IconButton>
                  )}
                </Stack>
              ))}
            </Stack>
            {!readOnly && (
              <Button
                size="small"
                startIcon={<Plus size={14} />}
                sx={{ mt: 1 }}
                disabled={form.steps.length >= 10}
                onClick={() => {
                  const last = form.steps.at(-1);
                  setForm({
                    ...form,
                    steps: [
                      ...form.steps,
                      {
                        extraHours: Math.min(23, (last?.extraHours ?? 4) + 1),
                        days: Math.min(5, (last?.days ?? 0) + 0.5),
                      },
                    ],
                  });
                }}
              >
                Add step
              </Button>
            )}
          </Box>

          <Divider />

          <Box>
            <Typography sx={{ fontSize: 13.5, fontWeight: 800, mb: 1 }}>Carry-forward</Typography>
            <Stack spacing={1.5}>
              {check(
                'carryForwardEnabled',
                'Carry leftover hours to the next day',
                'Only for work continued through 07:00 without stopping. Next day only.',
              )}
              <TextField
                size="small"
                type="number"
                label="Only from this many hours worked"
                value={form.carryForwardMinHours}
                disabled={readOnly || !form.carryForwardEnabled}
                onChange={(event) =>
                  setForm({ ...form, carryForwardMinHours: Number(event.target.value) })
                }
                sx={{ maxWidth: 260 }}
                slotProps={{ htmlInput: { min: 1, max: 24, step: 0.25 } }}
              />
            </Stack>
          </Box>

          <Divider />

          <Box>
            <Typography sx={{ fontSize: 13.5, fontWeight: 800, mb: 1 }}>
              Approval & admins
            </Typography>
            <Stack spacing={1.5}>
              {check(
                'requireApproval',
                'Comp off requests need approval',
                'Requests from Catch-up go to the person’s leave approvers. Off: granted when sent.',
              )}
              {check(
                'adminCanGrantWithoutRequest',
                'Admins can grant comp off without a request',
                'On the Overtime page, for days the person has not requested.',
              )}
              {check(
                'adminCanChangeAmount',
                'Admins can change the comp-off amount',
                'Give more or less than the steps say, and adjust a grant later.',
              )}
              {check(
                'autoGrant',
                'Grant comp off automatically',
                'Every long day is granted when it is counted: no request and no approval.',
              )}
            </Stack>
          </Box>

          {!validation.success && (
            <Alert severity="warning">
              {validation.error.issues.map((issue) => issue.message).join(' · ')}
            </Alert>
          )}

          {!readOnly && (
            <Stack direction="row" sx={{ gap: 1, justifyContent: 'flex-end' }}>
              <Button
                color="inherit"
                startIcon={<RotateCcw size={15} />}
                onClick={() => setForm(defaultOvertimeSettings)}
              >
                Defaults
              </Button>
              <Button
                variant="contained"
                startIcon={<Save size={15} />}
                disabled={!dirty || !validation.success || overtime.isSaving}
                onClick={() => void save()}
              >
                Save
              </Button>
            </Stack>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}
