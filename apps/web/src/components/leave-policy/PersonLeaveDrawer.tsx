import {
  employmentTypeLabels,
  leaveLedgerKindLabels,
  monthCreditStatusLabels,
  probationStatusLabels,
  type LeavePolicyPerson,
} from '@gnomon/shared';
import {
  Box,
  Button,
  CircularProgress,
  Divider,
  Drawer,
  IconButton,
  Stack,
  Typography,
} from '@mui/material';
import { Gift, Plus, UserCog, X } from 'lucide-react';

import { useLeaveLedger } from '../../lib/leave-policy';
import { creditedTypeNames } from './LeaveActionDialogs';
import { formatDays } from './grid-tools';

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Box>
      <Typography sx={{ fontSize: 11, color: 'text.secondary', fontWeight: 650 }}>
        {label}
      </Typography>
      <Typography sx={{ fontSize: 13.5, fontWeight: 600 }}>{value}</Typography>
    </Box>
  );
}

/** One person's leave details and balance history, with quick actions. */
export function PersonLeaveDrawer({
  person,
  year,
  onClose,
  onAction,
}: {
  person: LeavePolicyPerson | null;
  year: number;
  onClose: () => void;
  onAction: (action: 'add' | 'compoff' | 'employment') => void;
}) {
  const ledger = useLeaveLedger({ employeeId: person?.employeeId, year, limit: 300 });
  return (
    <Drawer anchor="right" open={Boolean(person)} onClose={onClose}>
      {person && (
        <Box sx={{ width: { xs: '100vw', sm: 460 }, p: 2.5 }}>
          <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <Box>
              <Typography sx={{ fontSize: 18, fontWeight: 700 }}>{person.name}</Typography>
              <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
                {person.employeeCode}
                {person.department ? ` · ${person.department}` : ''}
                {person.designation ? ` · ${person.designation}` : ''}
              </Typography>
            </Box>
            <IconButton aria-label="Close" onClick={onClose}>
              <X size={18} />
            </IconButton>
          </Stack>

          <Box sx={{ mt: 2, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5 }}>
            <Fact label="Employment" value={employmentTypeLabels[person.employmentType]} />
            <Fact
              label="Probation"
              value={`${probationStatusLabels[person.probationStatus]}${
                person.probationStatus === 'on_probation' && person.probationEndDate
                  ? ` until ${person.probationEndDate}`
                  : ''
              }`}
            />
            <Fact label="Joined" value={person.joiningDate ?? 'Not set'} />
            <Fact
              label="This month"
              value={`${monthCreditStatusLabels[person.month.status]}${person.month.note ? ` — ${person.month.note}` : ''}`}
            />
          </Box>

          <Box
            sx={{
              mt: 2,
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 1,
            }}
          >
            {(['casual', 'earned', 'comp_off'] as const).map((type) => (
              <Box
                key={type}
                sx={{
                  p: 1.25,
                  borderRadius: '12px',
                  border: '1px solid var(--g-border)',
                  opacity: person.blockedLeaveTypes.includes(type) ? 0.6 : 1,
                }}
              >
                <Typography sx={{ fontSize: 11, color: 'text.secondary', fontWeight: 650 }}>
                  {creditedTypeNames[type]}
                </Typography>
                <Typography sx={{ fontSize: 18, fontWeight: 750 }}>
                  {person.balances[type] === null ? '—' : formatDays(person.balances[type])}
                </Typography>
                {person.blockedLeaveTypes.includes(type) && (
                  <Typography sx={{ fontSize: 10.5, color: 'text.secondary' }}>
                    Cannot be applied for
                  </Typography>
                )}
              </Box>
            ))}
          </Box>
          {person.compOffExpiring && (
            <Typography sx={{ mt: 1, fontSize: 12, color: 'warning.main' }}>
              {formatDays(person.compOffExpiring.days)} comp off expires on{' '}
              {person.compOffExpiring.on}
            </Typography>
          )}

          <Stack direction="row" sx={{ mt: 2, gap: 1, flexWrap: 'wrap' }}>
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              startIcon={<Plus size={14} />}
              onClick={() => onAction('add')}
            >
              Add leave
            </Button>
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              startIcon={<Gift size={14} />}
              onClick={() => onAction('compoff')}
            >
              Comp off
            </Button>
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              startIcon={<UserCog size={14} />}
              onClick={() => onAction('employment')}
            >
              Employment
            </Button>
          </Stack>

          <Divider sx={{ my: 2 }} />
          <Typography sx={{ fontSize: 13.5, fontWeight: 750 }}>Balance history {year}</Typography>
          {ledger.isLoading ? (
            <CircularProgress size={20} sx={{ mt: 2 }} />
          ) : (ledger.data ?? []).length === 0 ? (
            <Typography sx={{ mt: 1, fontSize: 12.5, color: 'text.secondary' }}>
              No credits or changes recorded this year.
            </Typography>
          ) : (
            <Stack divider={<Divider flexItem />} sx={{ mt: 1 }}>
              {(ledger.data ?? []).map((entry) => (
                <Stack
                  key={entry.id}
                  direction="row"
                  sx={{
                    py: 0.9,
                    gap: 1.5,
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                  }}
                >
                  <Box sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontSize: 12.5, fontWeight: 650 }}>
                      {leaveLedgerKindLabels[entry.kind]} · {creditedTypeNames[entry.leaveType]}
                    </Typography>
                    <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
                      {entry.reason}
                      {entry.expiresOn && entry.kind === 'comp_off_grant'
                        ? ` · use by ${entry.expiresOn}`
                        : ''}
                      {entry.createdByName ? ` · by ${entry.createdByName}` : ''} ·{' '}
                      {new Date(entry.createdAt).toLocaleDateString('en-IN')}
                    </Typography>
                  </Box>
                  <Typography
                    sx={{
                      fontSize: 13,
                      fontWeight: 750,
                      whiteSpace: 'nowrap',
                      color:
                        entry.days < 0
                          ? 'error.main'
                          : entry.days > 0
                            ? 'success.main'
                            : 'text.secondary',
                    }}
                  >
                    {entry.days > 0
                      ? `+${formatDays(entry.days)}`
                      : entry.days === 0
                        ? '—'
                        : formatDays(entry.days)}
                  </Typography>
                </Stack>
              ))}
            </Stack>
          )}
        </Box>
      )}
    </Drawer>
  );
}
