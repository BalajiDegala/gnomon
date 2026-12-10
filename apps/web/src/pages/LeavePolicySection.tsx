import {
  employmentTypeLabels,
  type EmploymentType,
  type LeavePolicySettings,
  type LeaveRuleSettings,
  type LeaveType,
} from '@gnomon/shared';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  CircularProgress,
  FormControlLabel,
  MenuItem,
  Radio,
  RadioGroup,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { Save, Scale } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { useLeavePolicyAdministration } from '../lib/leave-policy';

const leaveTypeNames: Record<LeaveType, string> = {
  casual: 'Casual/Sick',
  earned: 'Privilege',
  comp_off: 'Comp off',
  unpaid: 'Unpaid',
};

function currentMonth() {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
}

/** Leave rules per employment type, probation, monthly credits and year end. */
export function LeavePolicySection({ onSaved }: { onSaved: (message: string) => void }) {
  const admin = useLeavePolicyAdministration();
  const [form, setForm] = useState<LeavePolicySettings | null>(null);
  const [capText, setCapText] = useState('');

  useEffect(() => {
    if (!admin.policy.data) return;
    const { updatedAt: _updatedAt, ...settings } = admin.policy.data;
    setForm(settings);
    setCapText(
      settings.earnedCarryForwardCap === null ? '' : String(settings.earnedCarryForwardCap),
    );
  }, [admin.policy.data]);

  if (!admin.canManage) return null;

  const update = (patch: Partial<LeavePolicySettings>) =>
    setForm((current) => (current ? { ...current, ...patch } : current));
  const updateRules = (patch: Partial<LeaveRuleSettings>) =>
    setForm((current) =>
      current ? { ...current, rules: { ...current.rules, ...patch } } : current,
    );
  const updateGroup = (
    group: EmploymentType,
    patch: Partial<LeavePolicySettings['employmentTypes'][EmploymentType]>,
  ) =>
    setForm((current) =>
      current
        ? {
            ...current,
            employmentTypes: {
              ...current.employmentTypes,
              [group]: { ...current.employmentTypes[group], ...patch },
            },
          }
        : current,
    );

  const submit = async () => {
    if (!form) return;
    const cap = capText.trim() === '' ? null : Number(capText);
    try {
      await admin.save.mutateAsync({ ...form, earnedCarryForwardCap: cap });
      onSaved('Leave policy saved.');
    } catch {
      // Shown in the section's error alert.
    }
  };

  return (
    <Card sx={{ boxShadow: 'none' }}>
      <CardContent sx={{ p: { xs: 2.5, md: 3 } }}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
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
            <Scale size={18} />
          </Box>
          <Box>
            <Typography sx={{ fontSize: 15, fontWeight: 800 }}>Leave policy</Typography>
            <Typography sx={{ mt: 0.35, color: 'text.secondary', fontSize: 11.5, maxWidth: 760 }}>
              Monthly credits and allowed leave types for permanent and contract employees,
              probation rules and what happens at year end. Each person&apos;s employment type,
              joining date and probation are set in People.
            </Typography>
          </Box>
        </Stack>

        {(admin.policy.error ?? admin.save.error) && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {(admin.policy.error ?? admin.save.error)?.message}
          </Alert>
        )}

        {form && (
          <Stack spacing={2.5} sx={{ mt: 2.5 }}>
            <Box sx={{ display: 'grid', gap: 1.5 }}>
              {(['permanent', 'contract'] as const).map((group) => {
                const rules = form.employmentTypes[group];
                return (
                  <Box
                    key={group}
                    sx={{
                      p: 1.75,
                      border: '1px solid var(--g-border)',
                      borderRadius: '14px',
                      display: 'grid',
                      gap: 1.5,
                      gridTemplateColumns: { xs: '1fr', md: '140px 170px 170px 1fr' },
                      alignItems: 'center',
                    }}
                  >
                    <Typography sx={{ fontSize: 14, fontWeight: 750 }}>
                      {employmentTypeLabels[group]}
                    </Typography>
                    <TextField
                      size="small"
                      type="number"
                      label="Casual/Sick per month"
                      value={rules.monthlyCasualDays}
                      onChange={(event) =>
                        updateGroup(group, { monthlyCasualDays: Number(event.target.value) })
                      }
                      slotProps={{ htmlInput: { min: 0, max: 5, step: 0.25 } }}
                    />
                    <TextField
                      size="small"
                      type="number"
                      label="Privilege per month"
                      value={rules.monthlyEarnedDays}
                      onChange={(event) =>
                        updateGroup(group, { monthlyEarnedDays: Number(event.target.value) })
                      }
                      slotProps={{ htmlInput: { min: 0, max: 5, step: 0.25 } }}
                    />
                    <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 1 }}>
                      {(Object.keys(leaveTypeNames) as LeaveType[]).map((leaveType) => (
                        <FormControlLabel
                          key={leaveType}
                          control={
                            <Checkbox
                              size="small"
                              checked={rules.allowedLeaveTypes.includes(leaveType)}
                              onChange={(event) =>
                                updateGroup(group, {
                                  allowedLeaveTypes: event.target.checked
                                    ? [...rules.allowedLeaveTypes, leaveType]
                                    : rules.allowedLeaveTypes.filter((type) => type !== leaveType),
                                })
                              }
                            />
                          }
                          label={
                            <Typography sx={{ fontSize: 12.5 }}>
                              {leaveTypeNames[leaveType]}
                            </Typography>
                          }
                        />
                      ))}
                    </Stack>
                  </Box>
                );
              })}
              <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                Ticked leave types are the ones each group may apply for.
              </Typography>
            </Box>

            <Box>
              <Typography sx={{ fontSize: 13, fontWeight: 800 }}>Probation</Typography>
              <FormControlLabel
                control={
                  <Switch
                    checked={form.probationBlocksEarned}
                    onChange={(event) => update({ probationBlocksEarned: event.target.checked })}
                  />
                }
                label="People on probation cannot apply for Privilege leave"
              />
              <Typography sx={{ mt: 1, fontSize: 12.5, fontWeight: 650 }}>
                During probation, monthly Privilege leave…
              </Typography>
              <RadioGroup
                value={form.creditEarnedDuringProbation ? 'build' : 'none'}
                onChange={(event) =>
                  update({ creditEarnedDuringProbation: event.target.value === 'build' })
                }
              >
                <FormControlLabel
                  value="build"
                  control={<Radio size="small" />}
                  label={
                    <Box>
                      <Typography sx={{ fontSize: 13 }}>
                        builds up, and is locked until probation is confirmed
                      </Typography>
                      <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                        e.g. after 6 months of probation the person has 6 PL ready to use on
                        confirmation
                      </Typography>
                    </Box>
                  }
                />
                <FormControlLabel
                  value="none"
                  control={<Radio size="small" />}
                  label={
                    <Box>
                      <Typography sx={{ fontSize: 13 }}>
                        is not credited until confirmation
                      </Typography>
                      <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                        Privilege leave starts building only from the month after confirmation
                      </Typography>
                    </Box>
                  }
                />
              </RadioGroup>
            </Box>

            <Box>
              <Typography sx={{ fontSize: 13, fontWeight: 800 }}>Monthly credits</Typography>
              <Typography sx={{ fontSize: 11.5, color: 'text.secondary', maxWidth: 760 }}>
                Credited automatically on the 1st of each month (India time), once per person and
                month. Choose the first month to credit so balances imported from HRMS are not
                credited twice.
              </Typography>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                sx={{ mt: 1, gap: 2, alignItems: { sm: 'center' } }}
              >
                <FormControlLabel
                  control={
                    <Switch
                      checked={form.monthlyCreditsEnabled}
                      onChange={(event) =>
                        update({
                          monthlyCreditsEnabled: event.target.checked,
                          monthlyCreditsFrom: form.monthlyCreditsFrom ?? currentMonth(),
                        })
                      }
                    />
                  }
                  label="Credit leave automatically every month"
                />
                <TextField
                  size="small"
                  type="month"
                  label="Starting from"
                  value={form.monthlyCreditsFrom ?? ''}
                  onChange={(event) => update({ monthlyCreditsFrom: event.target.value || null })}
                  slotProps={{ inputLabel: { shrink: true } }}
                  sx={{ width: 200 }}
                />
              </Stack>
            </Box>

            <Box>
              <Typography sx={{ fontSize: 13, fontWeight: 800 }}>Year end and comp off</Typography>
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mt: 1.25 }}>
                <TextField
                  select
                  size="small"
                  label="Casual/Sick at year end"
                  value={form.casualYearEnd}
                  onChange={(event) =>
                    update({ casualYearEnd: event.target.value as 'lapse' | 'carry' })
                  }
                  sx={{ minWidth: 220 }}
                >
                  <MenuItem value="lapse">Lapses (removed)</MenuItem>
                  <MenuItem value="carry">Carries forward</MenuItem>
                </TextField>
                <TextField
                  size="small"
                  type="number"
                  label="Privilege carry-forward limit"
                  value={capText}
                  onChange={(event) => setCapText(event.target.value)}
                  helperText="Days; leave empty for no limit"
                  slotProps={{ htmlInput: { min: 0, step: 0.5 } }}
                  sx={{ minWidth: 220 }}
                />
                <TextField
                  size="small"
                  type="number"
                  label="Comp off expires after"
                  value={form.compOffExpiryDays}
                  onChange={(event) => update({ compOffExpiryDays: Number(event.target.value) })}
                  helperText="Days after the day worked (90 ≈ 3 months)"
                  slotProps={{ htmlInput: { min: 1, max: 365 } }}
                  sx={{ minWidth: 220 }}
                />
              </Stack>
              <Typography sx={{ mt: 0.5, fontSize: 11.5, color: 'text.secondary' }}>
                Comp off carries into the new year until it expires.
              </Typography>
            </Box>

            <PolicyRules rules={form.rules} onChange={updateRules} />

            <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
              <Button
                variant="contained"
                disabled={admin.save.isPending}
                startIcon={
                  admin.save.isPending ? <CircularProgress size={15} /> : <Save size={15} />
                }
                onClick={() => void submit()}
              >
                Save leave policy
              </Button>
            </Stack>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
}

/** One Leave Policy v3.0 rule: a switch, what it does, and its values when on. */
function RuleRow({
  title,
  description,
  enabled,
  onToggle,
  children,
}: {
  title: string;
  description: string;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <Box
      sx={{
        p: 1.5,
        border: '1px solid var(--g-border)',
        borderRadius: '12px',
        display: 'grid',
        gap: 1,
        gridTemplateColumns: { xs: '1fr', md: '1fr auto' },
        alignItems: 'center',
        bgcolor: enabled ? 'var(--g-accent-soft)' : 'transparent',
      }}
    >
      <FormControlLabel
        sx={{ alignItems: 'flex-start', m: 0 }}
        control={
          <Switch
            size="small"
            checked={enabled}
            onChange={(event) => onToggle(event.target.checked)}
          />
        }
        label={
          <Box sx={{ pl: 1 }}>
            <Typography sx={{ fontSize: 13, fontWeight: 700 }}>{title}</Typography>
            <Typography sx={{ fontSize: 11.5, color: 'text.secondary', maxWidth: 680 }}>
              {description}
            </Typography>
          </Box>
        }
      />
      {children && (
        <Stack direction="row" spacing={1.5} sx={{ opacity: enabled ? 1 : 0.5 }}>
          {children}
        </Stack>
      )}
    </Box>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled,
  allowEmpty = false,
  helperText,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  min: number;
  max: number;
  step?: number;
  disabled: boolean;
  allowEmpty?: boolean;
  helperText?: string;
}) {
  return (
    <TextField
      size="small"
      type="number"
      label={label}
      value={value ?? ''}
      disabled={disabled}
      helperText={helperText}
      onChange={(event) => {
        const text = event.target.value;
        if (text === '') onChange(allowEmpty ? null : min);
        else onChange(Number(text));
      }}
      slotProps={{ htmlInput: { min, max, step } }}
      sx={{ width: 170 }}
    />
  );
}

/** Leave Policy v3.0: each rule applies only once it is switched on. */
function PolicyRules({
  rules,
  onChange,
}: {
  rules: LeaveRuleSettings;
  onChange: (patch: Partial<LeaveRuleSettings>) => void;
}) {
  return (
    <Box>
      <Typography sx={{ fontSize: 13, fontWeight: 800 }}>Leave Policy v3.0 rules</Typography>
      <Typography sx={{ fontSize: 11.5, color: 'text.secondary', maxWidth: 760 }}>
        Each rule applies only while it is switched on. Application rules are checked when someone
        applies for leave; existing requests are not changed.
      </Typography>
      <Stack spacing={1} sx={{ mt: 1.25 }}>
        <RuleRow
          title="Pro-rata credit for new joiners"
          description="In the joining month, Casual/Sick and Privilege leave are credited for the share of the month from the date of joining (rounded to the nearest half day). Uses the joining date set in People."
          enabled={rules.proRataJoiningMonth}
          onToggle={(enabled) => onChange({ proRataJoiningMonth: enabled })}
        />
        <RuleRow
          title="Privilege leave accumulation limit"
          description="Privilege leave builds up only to this limit; monthly credits that would go above it lapse."
          enabled={rules.earnedBalanceCap.enabled}
          onToggle={(enabled) =>
            onChange({ earnedBalanceCap: { ...rules.earnedBalanceCap, enabled } })
          }
        >
          <NumberField
            label="Limit (days)"
            value={rules.earnedBalanceCap.maxDays}
            min={1}
            max={365}
            step={0.5}
            disabled={!rules.earnedBalanceCap.enabled}
            onChange={(maxDays) =>
              onChange({ earnedBalanceCap: { ...rules.earnedBalanceCap, maxDays: maxDays ?? 60 } })
            }
          />
        </RuleRow>
        <RuleRow
          title="Advance notice for Privilege leave"
          description="Privilege leave must be applied this many days before it starts. People can still apply sooner by marking it as unforeseen circumstances; approvers see that mark."
          enabled={rules.earnedAdvanceNotice.enabled}
          onToggle={(enabled) =>
            onChange({ earnedAdvanceNotice: { ...rules.earnedAdvanceNotice, enabled } })
          }
        >
          <NumberField
            label="Notice (days)"
            value={rules.earnedAdvanceNotice.days}
            min={1}
            max={90}
            disabled={!rules.earnedAdvanceNotice.enabled}
            onChange={(days) =>
              onChange({ earnedAdvanceNotice: { ...rules.earnedAdvanceNotice, days: days ?? 7 } })
            }
          />
        </RuleRow>
        <RuleRow
          title="Deadline for Casual/Sick leave already taken"
          description="Casual/Sick leave taken in the past must be applied within this many working days after returning, or by the payroll cutoff, whichever is earlier. Later applications are refused and must go through HR."
          enabled={rules.casualLateApplication.enabled}
          onToggle={(enabled) =>
            onChange({ casualLateApplication: { ...rules.casualLateApplication, enabled } })
          }
        >
          <NumberField
            label="Working days"
            value={rules.casualLateApplication.workingDays}
            min={0}
            max={30}
            disabled={!rules.casualLateApplication.enabled}
            onChange={(workingDays) =>
              onChange({
                casualLateApplication: {
                  ...rules.casualLateApplication,
                  workingDays: workingDays ?? 3,
                },
              })
            }
          />
          <NumberField
            label="Payroll cutoff day"
            value={rules.casualLateApplication.payrollCutoffDay}
            min={1}
            max={31}
            allowEmpty
            helperText="Day of month; empty = none"
            disabled={!rules.casualLateApplication.enabled}
            onChange={(payrollCutoffDay) =>
              onChange({
                casualLateApplication: { ...rules.casualLateApplication, payrollCutoffDay },
              })
            }
          />
        </RuleRow>
        <RuleRow
          title="Sandwich rule for unplanned leave"
          description="For leave applied on or after its first day (unplanned / uninformed), weekly offs and holidays between the first and last day of leave count as leave and are deducted."
          enabled={rules.sandwichUnplannedLeave}
          onToggle={(enabled) => onChange({ sandwichUnplannedLeave: enabled })}
        />
        <RuleRow
          title="Medical certificate for sick leave"
          description="People choose Casual or Sick when applying Casual/Sick leave. Sick leave longer than this needs a medical certificate from a registered medical practitioner; the request is marked for approvers and HR."
          enabled={rules.sickCertificate.enabled}
          onToggle={(enabled) =>
            onChange({ sickCertificate: { ...rules.sickCertificate, enabled } })
          }
        >
          <NumberField
            label="More than (days)"
            value={rules.sickCertificate.afterDays}
            min={0.5}
            max={30}
            step={0.5}
            disabled={!rules.sickCertificate.enabled}
            onChange={(afterDays) =>
              onChange({ sickCertificate: { ...rules.sickCertificate, afterDays: afterDays ?? 2 } })
            }
          />
        </RuleRow>
        <RuleRow
          title="Unpaid leave only after paid leave is used up"
          description="Unpaid (no pay) leave can be applied only when the person has no Casual/Sick, Privilege or Comp off balance they are allowed to use."
          enabled={rules.unpaidOnlyWhenExhausted}
          onToggle={(enabled) => onChange({ unpaidOnlyWhenExhausted: enabled })}
        />
      </Stack>
    </Box>
  );
}
