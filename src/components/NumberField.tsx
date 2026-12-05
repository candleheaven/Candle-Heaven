import { useEffect, useRef, useState } from 'react';
import { TextField } from '@mui/material';
import type { TextFieldProps } from '@mui/material';

type Props = Omit<TextFieldProps, 'value' | 'onChange' | 'type'> & {
  value: number;
  onValueChange: (value: number) => void;
};

/**
 * A numeric TextField you can actually clear.
 *
 * Binding `value` straight to a number means the box can never be empty: the
 * moment you delete the last digit the handler sees "", coerces it to a number
 * (NaN, or a clamped minimum) and React writes a digit straight back — so the
 * field looks like it refuses to delete.
 *
 * This keeps the typed text as its own draft. While the draft is not a usable
 * number — empty, or part-way through "-" or "1." — the box shows what was
 * typed and the committed value is left alone, so nothing downstream ever
 * receives NaN.
 *
 * While the field has focus the typed text always wins. That matters when the
 * parent clamps what we emit: in a quantity field with a minimum of 1, typing
 * "0" as the first character of "05" commits 1, and without this the box would
 * be rewritten to "1" under the cursor. Blur reconciles the two.
 */
export default function NumberField({ value, onValueChange, onFocus, onBlur, ...rest }: Props) {
  const [draft, setDraft] = useState(() => String(value));
  const focused = useRef(false);

  // Follow the value when the parent changes it by other means: +/- buttons,
  // loading a record, a unit switch. Comparing numerically rather than by text
  // keeps a half-typed "1." or a trailing zero from being rewritten.
  useEffect(() => {
    if (!focused.current && Number(draft) !== value) setDraft(String(value));
    // Keyed on `value` alone — reacting to `draft` would fight the typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <TextField
      {...rest}
      type="number"
      value={draft}
      onFocus={e => {
        focused.current = true;
        onFocus?.(e);
      }}
      onChange={e => {
        const next = e.target.value;
        setDraft(next);
        const parsed = parseFloat(next);
        if (!Number.isNaN(parsed)) onValueChange(parsed);
      }}
      onBlur={e => {
        focused.current = false;
        // Show what was actually committed — an empty box, or a number the
        // parent clamped. "1.50" is left alone, since it already reads as 1.5.
        if (Number(draft) !== value) setDraft(String(value));
        onBlur?.(e);
      }}
    />
  );
}
