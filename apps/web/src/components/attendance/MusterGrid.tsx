import { Box, Stack, TablePagination, Tooltip, Typography } from '@mui/material';
import { memo, useMemo, useState } from 'react';

import {
  formatMinutes,
  isWeekend,
  musterCodeLabels,
  type MusterCode,
  type MusterLine,
} from '../../lib/attendance-view';

/** Colours per code, using the page's attendance tones. */
const codeTones: Record<Exclude<MusterCode, ''>, { bg: string; fg: string }> = {
  P: { bg: 'var(--g-pr-soft)', fg: 'var(--g-pr)' },
  HD: { bg: 'var(--g-pt-soft)', fg: 'var(--g-pt)' },
  PT: { bg: 'var(--g-pt-soft)', fg: 'var(--g-pt)' },
  LOP: { bg: 'var(--g-ab-soft)', fg: 'var(--g-ab)' },
  L: { bg: 'var(--g-lv-soft)', fg: 'var(--g-lv)' },
  H: { bg: 'var(--g-off-soft)', fg: 'var(--g-off)' },
  WO: { bg: 'transparent', fg: 'var(--g-nr)' },
  PR: { bg: 'var(--g-pn-soft)', fg: 'var(--g-pn)' },
};
const codeText: Record<Exclude<MusterCode, ''>, string> = {
  P: 'P',
  HD: '½',
  PT: 'PT',
  LOP: 'LOP',
  L: 'L',
  H: 'H',
  WO: 'WO',
  PR: 'PR',
};

const NAME_WIDTH = 220;
const CELL_WIDTH = 34;
const TOTAL_WIDTH = 54;
const totalColumns = [
  { key: 'present', label: 'P', title: 'Present days (half days count ½)' },
  { key: 'lop', label: 'LOP', title: 'LOP days' },
  { key: 'leave', label: 'L', title: 'Leave days' },
  { key: 'pending', label: 'PR', title: 'Days waiting for a regularisation' },
  { key: 'late', label: 'Late', title: 'Late starts' },
  { key: 'hours', label: 'Hours', title: 'Payable hours' },
] as const;

function dayHeader(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`);
  return {
    day: value.getUTCDate(),
    weekday: value.toLocaleDateString('en-IN', { weekday: 'narrow', timeZone: 'UTC' }),
  };
}

/** One person per line, a coloured code per day, totals at the end. */
export const MusterGrid = memo(function MusterGrid({
  lines,
  dates,
  today,
  onOpenDay,
  fill,
}: {
  lines: readonly MusterLine[];
  dates: readonly string[];
  today: string;
  onOpenDay: (employeeId: string, workDate: string) => void;
  fill?: boolean;
}) {
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(50);
  // Back to the first page when filters shrink the list below the current page.
  const safePage = page * rowsPerPage >= lines.length && page > 0 ? 0 : page;
  const visible = useMemo(
    () => lines.slice(safePage * rowsPerPage, safePage * rowsPerPage + rowsPerPage),
    [lines, safePage, rowsPerPage],
  );

  // Each line is its own fixed-width row (one huge CSS grid is slow to lay out).
  const headCell = { flex: 'none', borderBottom: '1px solid', borderColor: 'divider' };

  return (
    <Box
      sx={{
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '14px',
        bgcolor: 'var(--g-base)',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        ...(fill ? { flex: 1, minHeight: 0 } : {}),
      }}
    >
      <Box
        role="grid"
        aria-label="Monthly muster"
        data-testid="muster-grid"
        sx={{
          overflow: 'auto',
          maxHeight: fill ? undefined : 'calc(100vh - 360px)',
          ...(fill ? { flex: 1 } : {}),
        }}
      >
        <Box sx={{ width: 'max-content', minWidth: '100%', ...lineStyles }}>
          {/* Header */}
          <Box
            role="row"
            sx={{
              display: 'flex',
              position: 'sticky',
              top: 0,
              zIndex: 2,
              bgcolor: 'var(--g-base)',
            }}
          >
            <Box
              role="columnheader"
              sx={{
                ...headCell,
                width: NAME_WIDTH,
                position: 'sticky',
                left: 0,
                zIndex: 3,
                bgcolor: 'var(--g-base)',
                px: 1.5,
                py: 1,
                fontSize: 12,
                fontWeight: 800,
              }}
            >
              Employee ({lines.length.toLocaleString('en-IN')})
            </Box>
            {dates.map((date) => {
              const { day, weekday } = dayHeader(date);
              return (
                <Box
                  key={date}
                  role="columnheader"
                  aria-label={date}
                  sx={{
                    ...headCell,
                    width: CELL_WIDTH,
                    textAlign: 'center',
                    py: 0.5,
                    color: isWeekend(date) ? 'text.disabled' : 'text.primary',
                    outline: date === today ? '2px solid var(--g-accent)' : undefined,
                    outlineOffset: -2,
                  }}
                >
                  <Typography sx={{ fontSize: 12, fontWeight: 800, lineHeight: 1.2 }}>
                    {day}
                  </Typography>
                  <Typography sx={{ fontSize: 10, color: 'text.secondary', lineHeight: 1.2 }}>
                    {weekday}
                  </Typography>
                </Box>
              );
            })}
            {totalColumns.map((column) => (
              <Tooltip key={column.key} title={column.title}>
                <Box
                  role="columnheader"
                  sx={{
                    ...headCell,
                    width: TOTAL_WIDTH,
                    textAlign: 'right',
                    px: 1,
                    py: 1,
                    fontSize: 11.5,
                    fontWeight: 800,
                    borderLeft: column.key === 'present' ? '1px solid' : undefined,
                    borderLeftColor: 'divider',
                  }}
                >
                  {column.label}
                </Box>
              </Tooltip>
            ))}
          </Box>

          {/* Lines: plain elements styled by the grid's classes (fast with many people). */}
          {visible.map((line) => (
            <MusterLineView key={line.person.id} line={line} today={today} onOpenDay={onOpenDay} />
          ))}
        </Box>
        {lines.length === 0 && (
          <Box sx={{ p: 6, textAlign: 'center' }}>
            <Typography sx={{ fontWeight: 750 }}>No people match these filters</Typography>
          </Box>
        )}
      </Box>
      <Stack
        direction="row"
        sx={{
          alignItems: 'center',
          justifyContent: 'space-between',
          borderTop: '1px solid',
          borderColor: 'divider',
          px: 1.5,
          flexWrap: 'wrap',
        }}
      >
        <Stack direction="row" sx={{ gap: 1.25, flexWrap: 'wrap', py: 0.75 }}>
          {(Object.keys(codeText) as Array<Exclude<MusterCode, ''>>).map((code) => (
            <Stack key={code} direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
              <Box
                sx={{
                  px: 0.5,
                  minWidth: 20,
                  textAlign: 'center',
                  borderRadius: '5px',
                  fontSize: 10.5,
                  fontWeight: 800,
                  bgcolor: codeTones[code].bg,
                  color: codeTones[code].fg,
                }}
              >
                {codeText[code]}
              </Box>
              <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>
                {musterCodeLabels[code]}
              </Typography>
            </Stack>
          ))}
        </Stack>
        <TablePagination
          component="div"
          count={lines.length}
          page={safePage}
          rowsPerPage={rowsPerPage}
          rowsPerPageOptions={[25, 50, 100, 250]}
          onPageChange={(_event, value) => setPage(value)}
          onRowsPerPageChange={(event) => {
            setRowsPerPage(Number(event.target.value));
            setPage(0);
          }}
          labelRowsPerPage="People"
        />
      </Stack>
    </Box>
  );
});

const toneRules = Object.fromEntries(
  (Object.keys(codeTones) as Array<Exclude<MusterCode, ''>>).map((code) => [
    `& .mu-cell[data-code="${code}"] > span`,
    { backgroundColor: codeTones[code].bg, color: codeTones[code].fg },
  ]),
);

/** Styles for the line elements, set once on the grid instead of on each cell. */
const lineStyles = {
  '& .mu-row': { display: 'flex', contain: 'layout style' },
  '& .mu-name': {
    flex: 'none',
    width: NAME_WIDTH,
    position: 'sticky',
    left: 0,
    zIndex: 1,
    bgcolor: 'var(--g-base)',
    px: 1.5,
    py: 0.5,
    borderBottom: '1px solid',
    borderColor: 'divider',
    minWidth: 0,
    overflow: 'hidden',
  },
  '& .mu-name b, & .mu-name small': {
    display: 'block',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  '& .mu-name b': { fontSize: 12.5, fontWeight: 700 },
  '& .mu-name small': { fontSize: 11, color: 'text.secondary' },
  '& .mu-cell': {
    all: 'unset',
    flex: 'none',
    width: CELL_WIDTH,
    cursor: 'pointer',
    display: 'grid',
    placeItems: 'center',
    borderBottom: '1px solid',
    borderColor: 'divider',
  },
  '& .mu-cell[data-weekend]': { bgcolor: 'var(--g-nr-soft)' },
  '& .mu-cell > span': {
    width: 28,
    height: 22,
    display: 'grid',
    placeItems: 'center',
    borderRadius: '6px',
    fontSize: 10.5,
    fontWeight: 800,
    color: 'text.disabled',
    position: 'relative',
  },
  '& .mu-cell:hover > span, & .mu-cell:focus-visible > span': {
    outline: '2px solid var(--g-accent)',
  },
  '& .mu-cell i': {
    position: 'absolute',
    top: 1,
    right: 1,
    width: 5,
    height: 5,
    borderRadius: '50%',
    bgcolor: 'var(--g-accent)',
  },
  '& .mu-total': {
    flex: 'none',
    width: TOTAL_WIDTH,
    boxSizing: 'border-box',
    textAlign: 'right',
    px: 1,
    py: 0.75,
    fontSize: 12.5,
    fontWeight: 750,
    fontVariantNumeric: 'tabular-nums',
    borderBottom: '1px solid',
    borderColor: 'divider',
  },
  '& .mu-total[data-first]': { borderLeft: '1px solid', borderLeftColor: 'divider' },
  '& .mu-total[data-alert="lop"]': { color: 'var(--g-ab)' },
  '& .mu-total[data-alert="pending"]': { color: 'var(--g-pn)' },
  ...toneRules,
} as const;

const MusterLineView = memo(function MusterLineView({
  line,
  today,
  onOpenDay,
}: {
  line: MusterLine;
  today: string;
  onOpenDay: (employeeId: string, workDate: string) => void;
}) {
  const { person } = line;
  return (
    <div role="row" className="mu-row">
      <div role="rowheader" className="mu-name">
        <b>{person.displayName}</b>
        <small>
          {person.employeeCode}
          {person.departmentName ? ` · ${person.departmentName}` : ''}
        </small>
      </div>
      {line.cells.map((cell) => {
        const label = cell.code
          ? `${musterCodeLabels[cell.code]}${cell.row?.override ? ' (corrected by HR)' : ''}`
          : cell.date > today
            ? 'Not yet'
            : 'No record';
        const hours =
          cell.row && cell.row.payableMinutes > 0
            ? ` · ${formatMinutes(cell.row.payableMinutes)}`
            : '';
        return (
          <button
            key={cell.date}
            type="button"
            role="gridcell"
            className="mu-cell"
            data-code={cell.code || undefined}
            data-weekend={isWeekend(cell.date) || undefined}
            data-testid={`muster-${person.employeeCode}-${cell.date}`}
            aria-label={`${person.displayName} ${cell.date}: ${label}`}
            title={`${person.displayName} · ${cell.date} · ${label}${hours}`}
            onClick={() => onOpenDay(person.id, cell.date)}
          >
            <span>
              {cell.code ? codeText[cell.code] : cell.date > today ? '' : '·'}
              {cell.row?.override && <i />}
            </span>
          </button>
        );
      })}
      {totalColumns.map((column) => (
        <div
          key={column.key}
          className="mu-total"
          data-first={column.key === 'present' || undefined}
          data-alert={
            (column.key === 'lop' && line.totals.lop > 0) ||
            (column.key === 'pending' && line.totals.pending > 0)
              ? column.key
              : undefined
          }
        >
          {column.key === 'hours'
            ? (line.totals.payableMinutes / 60).toFixed(1)
            : line.totals[column.key]}
        </div>
      ))}
    </div>
  );
});
