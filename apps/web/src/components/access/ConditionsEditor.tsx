import {
  accessAttributeLabels,
  accessAttributes,
  type AccessAttribute,
  type AccessCondition,
  type AccessOption,
} from '@gnomon/shared';
import {
  Autocomplete,
  Button,
  IconButton,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Plus, X } from 'lucide-react';

/**
 * Builds "people whose Department is one of … and Designation is one of …".
 * An empty list means everyone.
 */
export function ConditionsEditor({
  label,
  value,
  options,
  onChange,
  emptyText = 'Everyone',
  disabled = false,
}: {
  label: string;
  value: AccessCondition[];
  options: Record<string, AccessOption[]>;
  onChange: (value: AccessCondition[]) => void;
  emptyText?: string;
  disabled?: boolean;
}) {
  const used = new Set(value.map((condition) => condition.attribute));
  const next = accessAttributes.find((attribute) => !used.has(attribute));
  const update = (index: number, patch: Partial<AccessCondition>) =>
    onChange(value.map((condition, i) => (i === index ? { ...condition, ...patch } : condition)));

  return (
    <Stack spacing={1}>
      <Typography sx={{ fontSize: 12.5, fontWeight: 800 }}>{label}</Typography>
      {value.length === 0 && (
        <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>{emptyText}</Typography>
      )}
      {value.map((condition, index) => {
        const choices = options[condition.attribute] ?? [];
        const selected = condition.values.map(
          (item) => choices.find((option) => option.value === item) ?? { value: item, label: item },
        );
        return (
          <Stack
            key={condition.attribute}
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1}
            sx={{ alignItems: { sm: 'flex-start' } }}
          >
            <TextField
              select
              size="small"
              label="Attribute"
              value={condition.attribute}
              disabled={disabled}
              sx={{ minWidth: 170 }}
              onChange={(event) =>
                update(index, { attribute: event.target.value as AccessAttribute, values: [] })
              }
            >
              {accessAttributes
                .filter((attribute) => attribute === condition.attribute || !used.has(attribute))
                .map((attribute) => (
                  <MenuItem key={attribute} value={attribute}>
                    {accessAttributeLabels[attribute]}
                  </MenuItem>
                ))}
            </TextField>
            <Autocomplete
              multiple
              size="small"
              disabled={disabled}
              options={choices}
              value={selected}
              freeSolo={
                condition.attribute === 'designation' || condition.attribute === 'department'
              }
              filterSelectedOptions
              isOptionEqualToValue={(option, item) =>
                option.value === (typeof item === 'string' ? item : item.value)
              }
              getOptionLabel={(option) => (typeof option === 'string' ? option : option.label)}
              onChange={(_event, items) =>
                update(index, {
                  values: items.map((item) => (typeof item === 'string' ? item : item.value)),
                })
              }
              renderInput={(params) => (
                <TextField {...params} label="is one of" placeholder="Choose…" />
              )}
              sx={{ flex: 1, minWidth: 220 }}
            />
            <Tooltip title="Remove condition">
              <span>
                <IconButton
                  aria-label={`Remove ${accessAttributeLabels[condition.attribute]} condition`}
                  size="small"
                  disabled={disabled}
                  onClick={() => onChange(value.filter((_, i) => i !== index))}
                >
                  <X size={15} />
                </IconButton>
              </span>
            </Tooltip>
          </Stack>
        );
      })}
      {next && (
        <Button
          size="small"
          startIcon={<Plus size={14} />}
          disabled={disabled}
          onClick={() => onChange([...value, { attribute: next, values: [] }])}
          sx={{ alignSelf: 'flex-start' }}
        >
          Add condition
        </Button>
      )}
    </Stack>
  );
}

/** Conditions with at least one value each (the ones worth saving). */
export function completeConditions(value: AccessCondition[]): AccessCondition[] {
  return value.filter((condition) => condition.values.length > 0);
}

export function describeConditions(
  value: AccessCondition[],
  options: Record<string, AccessOption[]>,
  emptyText = 'Everyone',
): string {
  if (value.length === 0) return emptyText;
  return value
    .map((condition) => {
      const choices = options[condition.attribute] ?? [];
      const names = condition.values.map(
        (item) => choices.find((option) => option.value === item)?.label ?? item,
      );
      return `${accessAttributeLabels[condition.attribute]} is ${names.join(', ')}`;
    })
    .join(' and ');
}
