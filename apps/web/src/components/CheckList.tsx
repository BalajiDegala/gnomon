import { Box, Button } from '@mui/material';
import { memo, useState } from 'react';

export interface CheckListItem {
  key: string;
  primary: string;
  /** Shown after the primary text in monospace (e.g. a login name). */
  secondary?: string;
}

/** Rows drawn before "Show all": keeps long directory lists quick to open. */
const DEFAULT_LIMIT = 200;

const CheckRow = memo(function CheckRow({
  item,
  checked,
  selectable,
  onToggle,
}: {
  item: CheckListItem;
  checked: boolean;
  selectable: boolean;
  onToggle: (key: string) => void;
}) {
  const text = (
    <span className="cl-text">
      {item.primary}
      {item.secondary !== undefined && <span className="cl-sub"> {item.secondary}</span>}
    </span>
  );
  if (!selectable) return <div className="cl-row">{text}</div>;
  return (
    <label className="cl-row" data-checked={checked || undefined}>
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggle(item.key)}
        aria-label={`Select ${item.primary}`}
      />
      {text}
    </label>
  );
});

/**
 * A long list of names with plain checkboxes. Native inputs and memoised rows
 * keep hundreds of directory accounts fast to open, tick and search.
 */
export function CheckList({
  items,
  selected,
  onToggle,
  selectable = true,
  maxHeight = 320,
  limit = DEFAULT_LIMIT,
  emptyText,
}: {
  items: CheckListItem[];
  selected: ReadonlySet<string>;
  /** Keep this stable (useCallback) so unchanged rows are not redrawn. */
  onToggle: (key: string) => void;
  selectable?: boolean;
  maxHeight?: number;
  limit?: number;
  emptyText?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? items : items.slice(0, limit);
  return (
    <Box
      sx={(theme) => ({
        mt: 1,
        maxHeight,
        overflowY: 'auto',
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: 'repeat(2, 1fr)', xl: 'repeat(3, 1fr)' },
        gap: 0.25,
        alignContent: 'start',
        '& .cl-row': {
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          minWidth: 0,
          px: 0.75,
          py: 0.5,
          borderRadius: '8px',
          fontSize: 12.5,
          cursor: selectable ? 'pointer' : 'default',
        },
        '& .cl-row:hover': { bgcolor: 'action.hover' },
        '& .cl-row[data-checked]': { bgcolor: 'action.selected' },
        '& .cl-row input': {
          width: 15,
          height: 15,
          m: 0,
          flex: '0 0 auto',
          cursor: 'pointer',
          accentColor: theme.palette.primary.main,
        },
        '& .cl-text': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        '& .cl-sub': { color: 'text.secondary', fontFamily: 'var(--g-mono)' },
      })}
    >
      {shown.map((item) => (
        <CheckRow
          key={item.key}
          item={item}
          checked={selected.has(item.key)}
          selectable={selectable}
          onToggle={onToggle}
        />
      ))}
      {items.length === 0 && emptyText && (
        <Box sx={{ p: 1, fontSize: 12, color: 'text.secondary' }}>{emptyText}</Box>
      )}
      {items.length > shown.length && (
        <Box sx={{ gridColumn: '1 / -1', py: 0.5 }}>
          <Button size="small" onClick={() => setShowAll(true)}>
            Show all {items.length} (showing {shown.length}; search to narrow)
          </Button>
        </Box>
      )}
    </Box>
  );
}
