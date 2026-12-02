import { alpha, Box, type SxProps, type Theme } from '@mui/material';
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';

import { formatDays } from './grid-tools';

const inputSx: SxProps<Theme> = {
  width: '100%',
  minWidth: 0,
  font: 'inherit',
  fontSize: 12.5,
  fontWeight: 600,
  color: 'text.primary',
  bgcolor: 'transparent',
  border: '1px solid',
  borderColor: 'var(--g-border)',
  borderRadius: '7px',
  px: 0.75,
  py: 0.45,
  outline: 'none',
  colorScheme: 'inherit',
  transition: 'border-color 120ms, background-color 120ms',
  '&:hover': { borderColor: 'text.secondary' },
  '&:focus': { borderColor: 'primary.main', bgcolor: 'var(--g-base)' },
  '& option': { bgcolor: 'background.paper', color: 'text.primary' },
};

/** Marks a changed, unsaved cell. */
function Frame({
  edited,
  title,
  children,
}: {
  edited: boolean;
  title?: string;
  children: ReactNode;
}) {
  return (
    <Box
      title={title}
      sx={{
        borderRadius: '8px',
        p: '2px',
        bgcolor: edited ? (theme) => alpha(theme.palette.warning.main, 0.2) : 'transparent',
        boxShadow: edited ? (theme) => `inset 0 0 0 1px ${theme.palette.warning.main}` : 'none',
      }}
    >
      {children}
    </Box>
  );
}

/** Enter moves to the same column in the next row, like a spreadsheet. */
function focusNext(event: KeyboardEvent<HTMLElement>, column: string) {
  const cells = [...document.querySelectorAll<HTMLElement>(`[data-edit-col="${column}"]`)];
  const next = cells[cells.indexOf(event.currentTarget) + (event.shiftKey ? -1 : 1)];
  next?.focus();
}

export function EditSelect<Value extends string>({
  column,
  label,
  value,
  options,
  edited,
  onChange,
}: {
  column: string;
  label: string;
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  edited: boolean;
  onChange: (value: Value) => void;
}) {
  return (
    <Frame edited={edited} title={edited ? 'Changed — not saved yet' : undefined}>
      <Box
        component="select"
        data-edit-col={column}
        aria-label={label}
        value={value}
        onChange={(event) => onChange((event.target as HTMLSelectElement).value as Value)}
        onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            focusNext(event, column);
          }
        }}
        sx={{ ...inputSx, cursor: 'pointer', pr: 0.25 } as SxProps<Theme>}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Box>
    </Frame>
  );
}

export function EditDate({
  column,
  label,
  value,
  edited,
  onChange,
}: {
  column: string;
  label: string;
  value: string | null;
  edited: boolean;
  onChange: (value: string | null) => void;
}) {
  return (
    <Frame edited={edited} title={edited ? 'Changed — not saved yet' : undefined}>
      <Box
        component="input"
        type="date"
        data-edit-col={column}
        aria-label={label}
        value={value ?? ''}
        onChange={(event) => onChange((event.target as HTMLInputElement).value || null)}
        onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            focusNext(event, column);
          }
        }}
        sx={{ ...inputSx, minWidth: 124 } as SxProps<Theme>}
      />
    </Frame>
  );
}

/**
 * A balance: type a number, Enter or leaving the cell keeps it, Escape undoes
 * the typing. Empty or invalid input goes back to the previous value.
 */
export function EditDays({
  column,
  label,
  value,
  edited,
  muted,
  onCommit,
}: {
  column: string;
  label: string;
  value: number | null;
  edited: boolean;
  /** Shown faded (the person cannot apply for this type). */
  muted?: boolean;
  onCommit: (value: number) => void;
}) {
  const shown = value === null ? '' : formatDays(value);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);

  const commit = () => {
    const text = draft.trim();
    const number = Number(text);
    if (
      text === '' ||
      !Number.isFinite(number) ||
      number < 0 ||
      number > 365 ||
      !Number.isInteger(number * 4)
    ) {
      setDraft(shown);
      return;
    }
    if (number !== value) onCommit(number);
  };

  return (
    <Frame
      edited={edited}
      title={edited ? 'Changed — not saved yet' : muted ? 'Cannot be applied for' : undefined}
    >
      <Box
        component="input"
        inputMode="decimal"
        data-edit-col={column}
        aria-label={label}
        placeholder="Not set"
        value={draft}
        onChange={(event) => setDraft((event.target as HTMLInputElement).value)}
        onFocus={(event) => (event.target as HTMLInputElement).select()}
        onBlur={commit}
        onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            focusNext(event, column);
          } else if (event.key === 'Escape') {
            setDraft(shown);
          }
        }}
        sx={
          {
            ...inputSx,
            width: 64,
            textAlign: 'right',
            opacity: muted && !edited ? 0.6 : 1,
          } as SxProps<Theme>
        }
      />
    </Frame>
  );
}
