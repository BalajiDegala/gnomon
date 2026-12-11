import { MAX_ATTENDANCE_RANGE_DAYS } from '@gnomon/shared';
import { Alert, Box, Button, Divider, Menu, MenuItem, Stack, TextField } from '@mui/material';
import { CalendarRange, ChevronDown } from 'lucide-react';
import { useState } from 'react';

import {
  datesBetween,
  monthRange,
  presetRange,
  rangePresetLabels,
  rangePresets,
} from '../../lib/attendance-view';

function short(date: string) {
  return new Date(`${date}T00:00:00.000Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** A readable label for a range: "June 2026", "12 Jun 2026", or "1 Jun – 15 Jun 2026". */
export function rangeLabel(from: string, to: string): string {
  if (from === to) return short(from);
  const month = monthRange(from.slice(0, 7));
  if (month.from === from && month.to === to) {
    return new Date(`${from}T00:00:00.000Z`).toLocaleDateString('en-IN', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  return `${short(from)} – ${short(to)}`;
}

/** Presets, a whole month, or any from–to up to the range limit. */
export function RangePicker({
  from,
  to,
  today,
  onChange,
}: {
  from: string;
  to: string;
  today: string;
  onChange: (range: { from: string; to: string }) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState({ from, to, month: from.slice(0, 7) });
  const days = draft.from && draft.to ? datesBetween(draft.from, draft.to).length : 0;
  const invalid =
    !draft.from || !draft.to || draft.from > draft.to || days > MAX_ATTENDANCE_RANGE_DAYS;
  const pick = (range: { from: string; to: string }) => {
    onChange(range);
    setAnchor(null);
  };
  return (
    <>
      <Button
        variant="outlined"
        color="inherit"
        data-testid="range-picker"
        startIcon={<CalendarRange size={16} />}
        endIcon={<ChevronDown size={15} />}
        onClick={(event) => {
          setDraft({ from, to, month: from.slice(0, 7) });
          setAnchor(event.currentTarget);
        }}
        sx={{ borderRadius: '10px', borderColor: 'divider', whiteSpace: 'nowrap', fontWeight: 750 }}
      >
        {from && to ? rangeLabel(from, to) : 'Choose dates'}
      </Button>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {rangePresets.map((preset) => (
          <MenuItem
            key={preset}
            data-testid={`range-${preset}`}
            onClick={() => pick(presetRange(preset, today))}
          >
            {rangePresetLabels[preset]}
          </MenuItem>
        ))}
        <Divider />
        <Box sx={{ px: 2, py: 1 }} onKeyDown={(event) => event.stopPropagation()}>
          <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
            <TextField
              size="small"
              type="month"
              label="Whole month"
              value={draft.month}
              onChange={(event) => setDraft({ ...draft, month: event.target.value })}
              slotProps={{ inputLabel: { shrink: true } }}
              sx={{ width: 170 }}
            />
            <Button
              size="small"
              disabled={!/^\d{4}-\d{2}$/.test(draft.month)}
              onClick={() => pick(monthRange(draft.month))}
            >
              Show
            </Button>
          </Stack>
          <Stack direction="row" sx={{ gap: 1, alignItems: 'center', mt: 1.5 }}>
            <TextField
              size="small"
              type="date"
              label="From"
              value={draft.from}
              onChange={(event) => setDraft({ ...draft, from: event.target.value })}
              slotProps={{
                inputLabel: { shrink: true },
                htmlInput: { 'data-testid': 'range-from' },
              }}
              sx={{ width: 160 }}
            />
            <TextField
              size="small"
              type="date"
              label="To"
              value={draft.to}
              onChange={(event) => setDraft({ ...draft, to: event.target.value })}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { 'data-testid': 'range-to' } }}
              sx={{ width: 160 }}
            />
            <Button
              size="small"
              disabled={invalid}
              data-testid="range-apply"
              onClick={() => pick({ from: draft.from, to: draft.to })}
            >
              Apply
            </Button>
          </Stack>
          {days > MAX_ATTENDANCE_RANGE_DAYS && (
            <Alert severity="warning" sx={{ mt: 1, py: 0 }}>
              Choose at most {MAX_ATTENDANCE_RANGE_DAYS} days.
            </Alert>
          )}
        </Box>
      </Menu>
    </>
  );
}
