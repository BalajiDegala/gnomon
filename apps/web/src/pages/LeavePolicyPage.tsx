import type { LeaveRuleSettings } from '@gnomon/shared';
import { Alert, Box, Chip, Stack } from '@mui/material';
import { useState } from 'react';

import { PageHeader } from '../components/data-view/PageHeader';
import { PageTabs } from '../components/data-view/PageTabs';
import { indiaToday, monthName } from '../components/leave-policy/grid-tools';
import { LedgerHistoryTab } from '../components/leave-policy/LedgerHistoryTab';
import { PeopleCreditsTab } from '../components/leave-policy/PeopleCreditsTab';
import { useLeavePolicyAdministration } from '../lib/leave-policy';
import { parseEnumValue, useUrlQueryState } from '../lib/url-query-state';
import { LeavePolicySection } from './LeavePolicySection';

const tabs = ['people', 'settings', 'history'] as const;

function activeRuleCount(rules: LeaveRuleSettings): number {
  return [
    rules.proRataJoiningMonth,
    rules.earnedBalanceCap.enabled,
    rules.earnedAdvanceNotice.enabled,
    rules.casualLateApplication.enabled,
    rules.sandwichUnplannedLeave,
    rules.sickCertificate.enabled,
    rules.unpaidOnlyWhenExhausted,
  ].filter(Boolean).length;
}
type Tab = (typeof tabs)[number];

/**
 * Leave policy: everyone's leave rules and balances with this month's credit
 * (people & credits), the policy itself (settings) and every change (history).
 */
export function LeavePolicyPage({ embedded = false }: { embedded?: boolean } = {}) {
  const admin = useLeavePolicyAdministration();
  const [tab, setTab] = useUrlQueryState<Tab>('tab', 'people', (value) =>
    parseEnumValue(value, tabs),
  );
  const [month, setMonth] = useUrlQueryState('month', indiaToday().slice(0, 7), (value) =>
    /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : null,
  );
  const [message, setMessage] = useState('');
  const policy = admin.policy.data;

  const summary = policy
    ? [
        `Permanent: ${policy.employmentTypes.permanent.monthlyCasualDays} CL + ${policy.employmentTypes.permanent.monthlyEarnedDays} PL a month`,
        `Contract: ${policy.employmentTypes.contract.monthlyCasualDays} CL${policy.employmentTypes.contract.monthlyEarnedDays ? ` + ${policy.employmentTypes.contract.monthlyEarnedDays} PL` : ''} a month`,
        policy.monthlyCreditsEnabled && policy.monthlyCreditsFrom
          ? `Automatic credit on the 1st from ${monthName(policy.monthlyCreditsFrom)}`
          : 'Automatic monthly credit is off',
        `Casual/Sick ${policy.casualYearEnd === 'lapse' ? 'lapses' : 'carries forward'} at year end`,
        `Comp off expires after ${policy.compOffExpiryDays} days`,
        `${activeRuleCount(policy.rules)} of 7 Leave Policy v3.0 rules on`,
      ]
    : [];

  return (
    <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 1600, mx: 'auto' }}>
      {!embedded && (
        <PageHeader
          eyebrow="HR & ADMIN"
          title="Leave policy"
          meta="Monthly credits, probation and contract rules, comp off and every balance change — for everyone in one place."
        />
      )}
      {summary.length > 0 && (
        <Stack direction="row" sx={{ gap: 0.75, flexWrap: 'wrap' }}>
          {summary.map((line) => (
            <Chip key={line} size="small" variant="outlined" label={line} />
          ))}
        </Stack>
      )}
      {message && (
        <Alert severity="success" onClose={() => setMessage('')}>
          {message}
        </Alert>
      )}
      <PageTabs
        value={tab}
        tabs={[
          { value: 'people', label: 'People & credits' },
          { value: 'settings', label: 'Policy settings' },
          { value: 'history', label: 'History' },
        ]}
        onChange={setTab}
        ariaLabel="Leave policy sections"
      />
      <Box>
        {tab === 'people' && (
          <PeopleCreditsTab
            month={month}
            onMonthChange={setMonth}
            expiryDays={policy?.compOffExpiryDays ?? 90}
            onMessage={setMessage}
          />
        )}
        {tab === 'settings' && <LeavePolicySection onSaved={setMessage} />}
        {tab === 'history' && <LedgerHistoryTab year={Number(month.slice(0, 4))} />}
      </Box>
    </Stack>
  );
}
