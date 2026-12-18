import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Chip,
  CircularProgress,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import {
  getWorkDate,
  type HealthCheck,
  type HealthLevel,
  type WorkforceCounts,
  type WorkforceToday,
} from '@gnomon/shared';
import { ArrowRight, BellRing, RefreshCw } from 'lucide-react';
import { useState } from 'react';

import { ConfirmDialog } from '../components/ConfirmDialog';
import { PageHeader } from '../components/data-view/PageHeader';
import { PageTabs, type PageTab } from '../components/data-view/PageTabs';
import { useAttendanceSources } from '../lib/attendance-sources';
import { useAttendanceActions } from '../lib/attendance-details';
import { NO_VALUE } from '../lib/attendance-view';
import { useAuth } from '../lib/auth';
import {
  clock,
  dateClock,
  healthHeadline,
  healthLevelLabels,
  healthLevelOrder,
  presentPercent,
  timeAgo,
  useSystemHealth,
  useWorkforceToday,
  WORKFORCE_PERMISSIONS,
} from '../lib/monitoring';
import { appViewFromPath } from '../navigation';
import { parseEnumValue, useUrlQueryState } from '../lib/url-query-state';

type MonitoringTab = 'workforce' | 'health';

const levelColors: Record<HealthLevel, { fg: string; bg: string }> = {
  error: { fg: 'var(--g-ab)', bg: 'var(--g-ab-soft)' },
  warn: { fg: 'var(--g-pt)', bg: 'var(--g-pt-soft)' },
  ok: { fg: 'var(--g-pr)', bg: 'var(--g-pr-soft)' },
  off: { fg: 'var(--g-muted)', bg: 'transparent' },
};

/** Opens an app link such as /administration?section=email without reloading. */
function openAppLink(href: string) {
  const [path = ''] = href.split('?');
  const view = appViewFromPath(path);
  if (!view) {
    window.location.assign(href);
    return;
  }
  window.history.pushState({ view }, '', href);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function AppLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Box
      component="a"
      href={href}
      onClick={(event: React.MouseEvent<HTMLAnchorElement>) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        openAppLink(href);
      }}
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        color: 'var(--g-accent-text)',
        fontSize: 12.5,
        fontWeight: 650,
        textDecoration: 'none',
        '&:hover': { textDecoration: 'underline' },
      }}
    >
      {children}
    </Box>
  );
}

const parseTab = (value: string) => parseEnumValue(value, ['workforce', 'health'] as const);

export function MonitoringPage() {
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const canWorkforce = WORKFORCE_PERMISSIONS.some((code) => permissions.includes(code));
  const canHealth = permissions.includes('system:events:read');
  const [tab, setTab] = useUrlQueryState<MonitoringTab>(
    'tab',
    canWorkforce ? 'workforce' : 'health',
    parseTab,
  );
  const current: MonitoringTab =
    tab === 'health' && canHealth ? 'health' : canWorkforce ? 'workforce' : 'health';
  const health = useSystemHealth(canHealth);
  const problems =
    health.data?.checks.filter((check) => check.level === 'error' || check.level === 'warn')
      .length ?? 0;
  const tabs: PageTab<MonitoringTab>[] = [
    ...(canWorkforce ? [{ value: 'workforce' as const, label: 'Today’s workforce' }] : []),
    ...(canHealth
      ? [
          {
            value: 'health' as const,
            label: 'System health',
            ...(problems ? { count: problems } : {}),
          },
        ]
      : []),
  ];

  return (
    <Stack sx={{ gap: 2.5 }}>
      <PageHeader
        eyebrow="REPORTING"
        title="Monitoring"
        meta="Who is in today, and whether Gnomon’s jobs, imports and emails are working. Refreshes every minute."
      />
      {tabs.length > 1 && (
        <PageTabs value={current} tabs={tabs} onChange={setTab} ariaLabel="Monitoring" />
      )}
      {current === 'workforce' ? <WorkforceTab /> : <HealthTab query={health} />}
    </Stack>
  );
}

/* ---------------------------------------------------------- system health */

function HealthTab({ query }: { query: ReturnType<typeof useSystemHealth> }) {
  if (query.isLoading) return <CircularProgress sx={{ alignSelf: 'center', my: 6 }} />;
  if (query.error || !query.data) {
    return <Alert severity="error">Could not check the system: {String(query.error ?? '')}</Alert>;
  }
  const health = query.data;
  const headline = healthHeadline(health);
  const checks = [...health.checks].sort(
    (left, right) => healthLevelOrder[left.level] - healthLevelOrder[right.level],
  );
  return (
    <Stack sx={{ gap: 2 }} data-testid="system-health">
      <Alert
        severity={
          headline.level === 'error' ? 'error' : headline.level === 'warn' ? 'warning' : 'success'
        }
        action={
          <Button
            size="small"
            color="inherit"
            startIcon={<RefreshCw size={14} />}
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            Check now
          </Button>
        }
      >
        <strong>{headline.text}</strong>
        <Typography component="span" sx={{ ml: 1, fontSize: 12.5, opacity: 0.8 }}>
          Checked {clock(health.checkedAt)}
          {health.version ? ` · version ${health.version}` : ''}
        </Typography>
      </Alert>
      <Box
        sx={{
          display: 'grid',
          gap: 2,
          gridTemplateColumns: { xs: '1fr', md: 'repeat(2, 1fr)', xl: 'repeat(3, 1fr)' },
        }}
      >
        {checks.map((check) => (
          <HealthCard key={check.id} check={check} />
        ))}
      </Box>
    </Stack>
  );
}

function HealthCard({ check }: { check: HealthCheck }) {
  const colors = levelColors[check.level];
  return (
    <Box
      data-testid={`health-${check.id}`}
      data-level={check.level}
      sx={{
        p: 2,
        borderRadius: '16px',
        bgcolor: 'var(--g-base)',
        boxShadow: 'var(--g-raised-sm)',
        borderLeft: `4px solid ${colors.fg}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        opacity: check.level === 'off' ? 0.75 : 1,
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Typography sx={{ fontSize: 14, fontWeight: 700 }}>{check.title}</Typography>
        <Chip
          size="small"
          label={healthLevelLabels[check.level]}
          sx={{
            height: 22,
            fontSize: 11,
            fontWeight: 750,
            color: colors.fg,
            bgcolor: colors.bg,
            border: check.level === 'off' ? '1px solid var(--g-border)' : 'none',
          }}
        />
      </Stack>
      <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{check.summary}</Typography>
      {check.details.length > 0 && (
        <Box component="ul" sx={{ m: 0, pl: 2.25, color: 'text.secondary', fontSize: 12.5 }}>
          {check.details.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </Box>
      )}
      <Stack
        direction="row"
        sx={{ mt: 'auto', pt: 0.5, alignItems: 'center', justifyContent: 'space-between' }}
      >
        <Typography sx={{ fontSize: 11.5, color: 'text.secondary' }}>
          {check.lastAt ? `Last: ${dateClock(check.lastAt)} (${timeAgo(check.lastAt)})` : ''}
        </Typography>
        {check.href && (
          <AppLink href={check.href}>
            Open <ArrowRight size={13} />
          </AppLink>
        )}
      </Stack>
    </Box>
  );
}

/* ------------------------------------------------------ today's workforce */

/** Attendance details for one day, with optional filters, where the people are listed. */
function detailsLink(workDate: string, filters: Record<string, string> = {}): string {
  const params = new URLSearchParams({ from: workDate, to: workDate, ...filters });
  return `/attendance-details?${params.toString()}`;
}

function WorkforceTab() {
  const { user } = useAuth();
  const today = getWorkDate(new Date());
  const [date, setDate] = useUrlQueryState('date', '', (value) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) && value <= today ? value : null,
  );
  const [confirmRemind, setConfirmRemind] = useState(false);
  const query = useWorkforceToday(date, true);
  const { remind } = useAttendanceActions();
  const data = query.data;

  if (query.isLoading) return <CircularProgress sx={{ alignSelf: 'center', my: 6 }} />;
  if (query.error || !data) {
    return (
      <Alert severity="error">Could not load today’s workforce: {String(query.error ?? '')}</Alert>
    );
  }

  const yesterday = shiftDay(today, -1);
  const canRemind = !data.isToday && (user?.permissions.includes('attendance:override') ?? false);
  const remindable = data.people.filter((person) => person.state === 'not_in');
  const link = (filters?: Record<string, string>) => detailsLink(data.workDate, filters);

  return (
    <Stack sx={{ gap: 2 }} data-testid="workforce-today">
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        sx={{ gap: 1.5, alignItems: { md: 'center' } }}
      >
        <ToggleButtonGroup
          exclusive
          size="small"
          value={
            data.workDate === today ? 'today' : data.workDate === yesterday ? 'yesterday' : null
          }
          onChange={(_event, value: 'today' | 'yesterday' | null) => {
            if (value) setDate(value === 'today' ? '' : yesterday);
          }}
        >
          <ToggleButton value="today">Today</ToggleButton>
          <ToggleButton value="yesterday">Yesterday</ToggleButton>
        </ToggleButtonGroup>
        <TextField
          type="date"
          size="small"
          label="Day"
          value={data.workDate}
          onChange={(event) => {
            const value = event.target.value;
            if (/^\d{4}-\d{2}-\d{2}$/.test(value) && value <= today)
              setDate(value === today ? '' : value);
          }}
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { max: today, 'data-testid': 'workforce-date' },
          }}
          sx={{ width: 170 }}
        />
        <Typography sx={{ fontSize: 12.5, color: 'text.secondary', flex: 1 }}>
          {data.workingDay ? '' : 'Weekend · '}Updated {clock(data.checkedAt)}
          {query.isFetching ? ' · refreshing…' : ''}
        </Typography>
        {canRemind && remindable.length > 0 && (
          <Button
            variant="outlined"
            startIcon={<BellRing size={15} />}
            disabled={remind.isPending}
            onClick={() => setConfirmRemind(true)}
          >
            Remind {remindable.length} not in to explain
          </Button>
        )}
        <AppLink href={link()}>
          Open in Attendance details <ArrowRight size={14} />
        </AppLink>
      </Stack>

      <Freshness data={data} />

      <ConfirmDialog
        open={confirmRemind}
        title={`Remind ${remindable.length} people?`}
        confirmLabel="Send reminders"
        busy={remind.isPending}
        onCancel={() => setConfirmRemind(false)}
        onConfirm={() =>
          remind.mutate(
            {
              items: remindable.slice(0, 500).map((person) => ({
                employeeId: person.employeeId,
                workDate: data.workDate,
              })),
              note: '',
            },
            { onSettled: () => setConfirmRemind(false) },
          )
        }
      >
        Everyone listed as not in on {data.workDate} gets a notification (and an email when email is
        on) asking them to explain the day in Catch-up. People already reminded today are skipped.
      </ConfirmDialog>
      {remind.data && (
        <Alert severity="success" onClose={() => remind.reset()}>
          Reminded {remind.data.people} people ({remind.data.emailed} by email).
        </Alert>
      )}
      {remind.error && <Alert severity="error">{String(remind.error)}</Alert>}

      <Box
        sx={{
          display: 'grid',
          gap: 1.5,
          gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(3, 1fr)', lg: 'repeat(6, 1fr)' },
        }}
      >
        <Tile
          label="Expected"
          value={data.counts.expected}
          href={link()}
          hint={percentHint(data.counts)}
        />
        <Tile
          label="In office"
          value={data.counts.office}
          tone="office"
          href={link({ mode: 'office' })}
        />
        <Tile
          label="Working from home"
          value={data.counts.home}
          tone="home"
          href={link({ mode: 'home' })}
        />
        <Tile
          label="Not in yet"
          value={data.counts.notIn}
          tone="not_in"
          href={link({ status: 'absent' })}
        />
        <Tile
          label={`Late (> ${data.graceMinutes} min)`}
          value={data.counts.late}
          tone="late"
          href={link({ issues: 'late' })}
        />
        <Tile
          label="On leave"
          value={data.counts.leave}
          tone="leave"
          href={link({ status: 'leave' })}
        />
      </Box>

      <DepartmentTable
        departments={data.departments}
        linkFor={(name) => link({ dept: name ?? NO_VALUE })}
      />
      <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
        Click a number or a department to see the people in Attendance details.
      </Typography>
    </Stack>
  );
}

function shiftDay(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function percentHint(counts: WorkforceCounts): string {
  const percent = presentPercent(counts);
  return percent === null ? '' : `${percent}% in`;
}

/** How fresh the door punches are: they arrive by import, not live. */
function Freshness({ data }: { data: WorkforceToday }) {
  const inUse = useAttendanceSources().current;
  // Sources turned off in Administration → Attendance sources are not expected.
  const lines = (
    [
      ['Biometric', data.freshness.biometric, inUse.biometric],
      ['Access card', data.freshness.accessCard, inUse.accessCard],
    ] as const
  ).filter(([, , on]) => on);
  if (lines.length === 0) {
    return (
      <Alert severity="info" data-testid="workforce-freshness">
        <Typography sx={{ fontSize: 13 }}>
          Biometric and access card are not used: attendance comes from website timecards, which are
          live.
        </Typography>
      </Alert>
    );
  }
  const newest = lines
    .map(([, source]) => source.latestEventAt ?? '')
    .sort()
    .at(-1);
  // The day's punches are missing when the newest punch belongs to an earlier work day.
  const behind = !newest || getWorkDate(new Date(newest)) < data.workDate;
  return (
    <Alert severity={behind ? 'warning' : 'info'} data-testid="workforce-freshness">
      <Typography sx={{ fontSize: 13 }}>
        {lines.map(([label, source], index) => (
          <span key={label}>
            {index > 0 ? ' · ' : ''}
            <strong>{label}</strong> punches up to {dateClock(source.latestEventAt)}
            {source.latestImportAt ? ` (imported ${timeAgo(source.latestImportAt)})` : ''}
          </span>
        ))}
        {' · '}Website timecards are live.
      </Typography>
      {behind && (
        <Typography sx={{ fontSize: 12.5, mt: 0.5 }}>
          Today’s door punches have not been imported yet, so people in the office may show as “Not
          in yet”.
        </Typography>
      )}
    </Alert>
  );
}

type TileTone = 'office' | 'home' | 'not_in' | 'leave' | 'late';
const toneColor: Record<TileTone, string> = {
  office: 'var(--g-pr)',
  home: 'var(--g-pn)',
  not_in: 'var(--g-ab)',
  leave: 'var(--g-lv)',
  late: 'var(--g-pt)',
};

function Tile({
  label,
  value,
  tone,
  hint,
  href,
}: {
  label: string;
  value: number;
  tone?: TileTone;
  hint?: string;
  href: string;
}) {
  return (
    <ButtonBase
      component="a"
      href={href}
      title="Show these people in Attendance details"
      onClick={(event: React.MouseEvent) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        openAppLink(href);
      }}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        p: 1.75,
        borderRadius: '14px',
        bgcolor: 'var(--g-base)',
        boxShadow: 'var(--g-raised-sm)',
        textAlign: 'left',
        color: 'inherit',
        '&:hover': { outline: '2px solid var(--g-accent)' },
      }}
    >
      <Typography
        sx={{
          fontSize: 26,
          fontWeight: 750,
          lineHeight: 1.1,
          color: tone ? toneColor[tone] : 'text.primary',
        }}
      >
        {value}
      </Typography>
      <Typography sx={{ fontSize: 12.5, color: 'text.secondary', fontWeight: 600 }}>
        {label}
        {hint ? ` · ${hint}` : ''}
      </Typography>
    </ButtonBase>
  );
}

function DepartmentTable({
  departments,
  linkFor,
}: {
  departments: WorkforceToday['departments'];
  linkFor: (departmentName: string | null) => string;
}) {
  const [open, setOpen] = useState(false);
  const shown = open ? departments : departments.slice(0, 8);
  const headers = ['Department', 'Expected', 'Office', 'Home', 'Leave', 'Not in', 'Late', '% in'];
  return (
    <Box
      sx={{
        borderRadius: '16px',
        bgcolor: 'var(--g-base)',
        boxShadow: 'var(--g-raised-sm)',
        overflowX: 'auto',
        '& table': { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 },
        '& th': {
          textAlign: 'right',
          px: 1.5,
          py: 1,
          fontSize: 11,
          letterSpacing: 0.6,
          textTransform: 'uppercase',
          color: 'text.secondary',
          borderBottom: '1px solid var(--g-border)',
        },
        '& td': { textAlign: 'right', px: 1.5, py: 0.75, fontVariantNumeric: 'tabular-nums' },
        '& th:first-of-type, & td:first-of-type': { textAlign: 'left' },
        '& tbody tr': { cursor: 'pointer' },
        '& tbody tr:hover': { bgcolor: 'var(--g-hover, rgba(127,127,127,0.08))' },
        '& td[data-alert="true"]': { color: 'var(--g-ab)', fontWeight: 700 },
      }}
    >
      <table aria-label="By department">
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header}>{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => {
            const key = row.departmentName ?? '';
            const percent = presentPercent(row);
            return (
              <tr
                key={key || '-'}
                title="Show this department in Attendance details"
                onClick={() => openAppLink(linkFor(row.departmentName))}
              >
                <td>{row.departmentName ?? 'Unassigned'}</td>
                <td>{row.expected}</td>
                <td>{row.office}</td>
                <td>{row.home}</td>
                <td>{row.leave}</td>
                <td data-alert={row.notIn > 0}>{row.notIn}</td>
                <td>{row.late}</td>
                <td>{percent === null ? '—' : `${percent}%`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {departments.length > 8 && (
        <Button size="small" onClick={() => setOpen((value) => !value)} sx={{ m: 1 }}>
          {open ? 'Show fewer' : `Show all ${departments.length} departments`}
        </Button>
      )}
    </Box>
  );
}
