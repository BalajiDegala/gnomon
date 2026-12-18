import {
  Alert,
  Box,
  List,
  ListItemButton,
  ListItemText,
  ListSubheader,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { PageHeader } from '../components/data-view/PageHeader';
import { HelpGuideView } from '../components/help/HelpGuideView';
import { helpGuides } from '../content/help';
import { useAuth } from '../lib/auth';
import { canManageRoles } from '../lib/security';
import { useLocationAdministration } from '../lib/policies';
import { confirmDiscardChanges } from '../lib/unsaved-changes';
import { useUrlQueryState } from '../lib/url-query-state';
import { AttendanceImportsPage } from './AttendanceImportsPage';
import { AttendanceSourcesSection } from './AttendanceSourcesSection';
import { LdapSettingsSection } from './LdapSettingsSection';
import { LdapSyncSection } from './LdapSyncSection';
import { LeaveBalanceImportSection } from './LeaveBalanceImportSection';
import { LeavePolicyPage } from './LeavePolicyPage';
import { LocationAdministrationSection } from './LocationAdministrationSection';
import { OvertimePage } from './OvertimePage';
import { OvertimeSettingsSection } from './OvertimeSettingsSection';
import { PolicyAdministrationPage } from './PolicyAdministrationPage';
import { RolesPermissionsPage } from './RolesPermissionsPage';
import { SecurityAdministrationSection } from './SecurityAdministrationSection';
import { ShiftAdministrationSection } from './ShiftAdministrationSection';
import { SitePreferencesPage } from './SitePreferencesPage';
import { SitePreferencesTransferSection } from './SitePreferencesTransferSection';
import { SmtpSettingsSection } from './SmtpSettingsSection';
import { TimecardDataImportSection } from './TimecardDataImportSection';
import { TipsSettingsSection } from './TipsSettingsSection';

/** One page of Administration, shown in the left-hand menu under its group. */
interface AdminPage {
  id: string;
  group: string;
  label: string;
  description: string;
  visible: boolean;
  render: (onSaved: (message: string) => void) => ReactNode;
}

/** Older links used `section=` values from the tabbed layout. */
const legacySections: Record<string, string> = {
  site_preferences: 'departments',
  imports: 'attendance-imports',
  leave_policy: 'holidays',
  security: 'access',
};

function LocationsPage() {
  const directory = useLocationAdministration();
  return <LocationAdministrationSection directory={directory} />;
}

/**
 * Administration: every setting and tool in one place, grouped in a left-hand
 * menu. Each page is listed only for people allowed to use it.
 */
export function AdministrationPage() {
  const { user } = useAuth();
  const permissions: readonly string[] = user?.permissions ?? [];
  const canImport = permissions.includes('imports:create');
  const canManagePolicy = permissions.includes('policy:manage');
  const canManageBalances = permissions.includes('employee:update');
  const canManageRolesForAll = canManageRoles(user);
  const canManageApprovers = permissions.includes('approvers:manage');
  const canOrganisation = permissions.includes('settings:organisation');
  const canDirectory = permissions.includes('settings:directory');
  const canCommunication = permissions.includes('settings:communication');
  const canSystem = permissions.includes('settings:system');
  const canReadOvertime = permissions.includes('overtime:read');
  const canManageOvertime = permissions.includes('overtime:manage');
  const [message, setMessage] = useState('');

  const pages = useMemo<AdminPage[]>(
    () => [
      {
        id: 'departments',
        group: 'Organisation',
        label: 'Departments & approvers',
        description:
          'Leave approval route for every department: Approver 1, an optional Approver 2 pool and extra email recipients.',
        visible: canManageApprovers,
        render: () => <SitePreferencesPage part="departments" />,
      },
      {
        id: 'locations',
        group: 'Organisation',
        label: 'Locations',
        description: 'Office locations and who works at each.',
        visible: canManagePolicy || canManageBalances,
        render: () => <LocationsPage />,
      },
      {
        id: 'shifts',
        group: 'Organisation',
        label: 'Shifts',
        description: 'Work shifts people choose from when they start their timecard.',
        visible: canOrganisation,
        render: (onSaved) => <ShiftAdministrationSection onSaved={onSaved} />,
      },
      {
        id: 'access',
        group: 'People & access',
        label: 'Access & roles',
        description: 'Who can sign in and which roles each person has.',
        visible: canManageRolesForAll,
        render: () => <SecurityAdministrationSection />,
      },
      {
        id: 'roles',
        group: 'People & access',
        label: 'Roles & permissions',
        description:
          'What each role can do, custom roles, automatic rules, and who can do what (and why).',
        visible: canManageRolesForAll,
        render: () => <RolesPermissionsPage />,
      },
      {
        id: 'directory',
        group: 'People & access',
        label: 'Directory (Active Directory)',
        description: 'Sign-in with Active Directory and the nightly directory sync.',
        visible: canDirectory,
        render: (onSaved) => (
          <Stack spacing={2.5}>
            <LdapSettingsSection onSaved={onSaved} />
            <LdapSyncSection onSaved={onSaved} />
          </Stack>
        ),
      },
      {
        id: 'users-import',
        group: 'People & access',
        label: 'Users CSV import',
        description: 'Add and update people, departments and approvers from users.csv.',
        visible: canManageApprovers && canImport,
        render: () => <SitePreferencesPage part="users" />,
      },
      {
        id: 'attendance-imports',
        group: 'Time & attendance',
        label: 'Attendance imports',
        description: 'Door and biometric punches, and timecard data from other systems.',
        visible: canImport || canManagePolicy,
        render: (onSaved) => (
          <Stack spacing={2.5}>
            {canImport && <AttendanceImportsPage embedded />}
            {canManagePolicy && <TimecardDataImportSection onSaved={onSaved} />}
          </Stack>
        ),
      },
      {
        id: 'attendance-sources',
        group: 'Time & attendance',
        label: 'Attendance sources',
        description:
          'Use or stop using biometric and access-card punches. Not used: attendance relies on the rest.',
        visible: canManagePolicy,
        render: (onSaved) => <AttendanceSourcesSection onSaved={onSaved} />,
      },
      {
        id: 'overtime',
        group: 'Time & attendance',
        label: 'Overtime & comp off',
        description:
          'Every long day, the comp off it earns and carry-forward, whether or not the person asked. Grant, adjust or reject.',
        visible: canReadOvertime,
        render: () => <OvertimePage />,
      },
      {
        id: 'overtime-settings',
        group: 'Time & attendance',
        label: 'Overtime settings',
        description:
          'Normal day length, comp-off steps, carry-forward, and what admins may do on the Overtime page.',
        visible: canManageOvertime,
        render: (onSaved) => <OvertimeSettingsSection onSaved={onSaved} />,
      },
      {
        id: 'leave-policy',
        group: 'Leave',
        label: 'Leave policy & credits',
        description:
          'Monthly credits, policy rules, comp off and every balance change, for everyone.',
        visible: canManagePolicy,
        render: () => <LeavePolicyPage embedded />,
      },
      {
        id: 'holidays',
        group: 'Leave',
        label: 'Holidays & balances',
        description: 'Holiday calendar and adjusting one person’s leave balance.',
        visible: canManagePolicy || canManageBalances,
        render: () => <PolicyAdministrationPage />,
      },
      {
        id: 'leave-balance-import',
        group: 'Leave',
        label: 'Leave balances import',
        description: 'Load opening leave balances from the HR workbook.',
        visible: canManagePolicy,
        render: (onSaved) => <LeaveBalanceImportSection onSaved={onSaved} />,
      },
      {
        id: 'email',
        group: 'Communication',
        label: 'Email (SMTP)',
        description: 'The mail server Gnomon sends notifications through.',
        visible: canCommunication,
        render: (onSaved) => <SmtpSettingsSection onSaved={onSaved} />,
      },
      {
        id: 'tips',
        group: 'Communication',
        label: 'Tips',
        description: 'Tips shown to people on their Overview.',
        visible: canCommunication,
        render: (onSaved) => <TipsSettingsSection onSaved={onSaved} />,
      },
      {
        id: 'settings-transfer',
        group: 'System',
        label: 'Settings export / import',
        description: 'Save these settings to a JSON file or load them from one.',
        visible: canSystem,
        render: (onSaved) => <SitePreferencesTransferSection onSaved={onSaved} />,
      },
      {
        id: 'guide',
        group: 'System',
        label: 'Admin guide',
        description: 'How each part of Administration works.',
        visible: true,
        render: () => <HelpGuideView guide={helpGuides.admin} />,
      },
    ],
    [
      canImport,
      canManageBalances,
      canManagePolicy,
      canManageRolesForAll,
      canManageApprovers,
      canOrganisation,
      canDirectory,
      canCommunication,
      canSystem,
      canReadOvertime,
      canManageOvertime,
    ],
  );
  const visiblePages = pages.filter((page) => page.visible);
  const defaultPage = visiblePages[0]?.id ?? 'guide';
  const [section, setSection] = useUrlQueryState('section', defaultPage, (value) => {
    const id = legacySections[value] ?? value;
    return pages.some((page) => page.id === id) ? id : null;
  });
  const current = visiblePages.find((page) => page.id === section);

  useEffect(() => {
    if (!current) setSection(defaultPage);
  }, [current, defaultPage, setSection]);

  const open = (id: string) => {
    if (id === section || !confirmDiscardChanges()) return;
    setMessage('');
    setSection(id);
  };

  const groups = [...new Set(visiblePages.map((page) => page.group))];

  return (
    <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 1600, mx: 'auto' }}>
      <PageHeader
        eyebrow="WORKFORCE OPERATIONS"
        title="Administration"
        meta="Organisation, access, attendance, leave and system settings."
      />

      {/* Small screens: a menu instead of the side list. */}
      <TextField
        select
        size="small"
        label="Section"
        value={current?.id ?? ''}
        onChange={(event) => open(event.target.value)}
        sx={{ display: { xs: 'flex', md: 'none' } }}
      >
        {visiblePages.map((page) => (
          <MenuItem key={page.id} value={page.id}>
            {page.group} · {page.label}
          </MenuItem>
        ))}
      </TextField>

      <Stack direction="row" sx={{ gap: 3, alignItems: 'flex-start' }}>
        <Box
          component="nav"
          aria-label="Administration sections"
          sx={{
            display: { xs: 'none', md: 'block' },
            width: 250,
            flex: '0 0 auto',
            position: 'sticky',
            top: 16,
            border: '1px solid var(--g-border)',
            borderRadius: '14px',
            bgcolor: 'background.paper',
            py: 0.5,
          }}
        >
          {groups.map((group) => (
            <List
              key={group}
              dense
              disablePadding
              subheader={
                <ListSubheader
                  disableSticky
                  sx={{
                    bgcolor: 'transparent',
                    lineHeight: '32px',
                    fontSize: 10.5,
                    fontWeight: 850,
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    color: 'text.secondary',
                  }}
                >
                  {group}
                </ListSubheader>
              }
            >
              {visiblePages
                .filter((page) => page.group === group)
                .map((page) => (
                  <ListItemButton
                    key={page.id}
                    selected={page.id === current?.id}
                    onClick={() => open(page.id)}
                    sx={{ mx: 0.75, borderRadius: '9px', py: 0.5 }}
                  >
                    <ListItemText
                      primary={page.label}
                      slotProps={{ primary: { sx: { fontSize: 13, fontWeight: 650 } } }}
                    />
                  </ListItemButton>
                ))}
            </List>
          ))}
        </Box>

        <Stack spacing={2} sx={{ flex: 1, minWidth: 0 }}>
          {current && (
            <Box>
              <Typography component="h2" sx={{ fontSize: 18, fontWeight: 850 }}>
                {current.label}
              </Typography>
              <Typography sx={{ mt: 0.4, color: 'text.secondary', fontSize: 12.5 }}>
                {current.description}
              </Typography>
            </Box>
          )}
          {message && (
            <Alert severity="success" onClose={() => setMessage('')}>
              {message}
            </Alert>
          )}
          {current?.render(setMessage)}
        </Stack>
      </Stack>
    </Stack>
  );
}
