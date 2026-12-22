import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

interface NumberFieldProps {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step: number;
  digits?: number;
  disabled?: boolean;
  inputId?: string;
  onCommit: (value: number) => Promise<boolean>;
}

/** Edits are only sent on Enter or Set, never while typing. Arrow keys nudge the draft. */
export function NumberField({ label, unit, value, min, max, step, digits = 2, disabled, inputId, onCommit }: NumberFieldProps) {
  const fallbackId = useId();
  const id = inputId ?? fallbackId;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parsed = Number((draft ?? '').replace(',', '.'));
  const invalid = draft !== null && (draft.trim() === '' || !Number.isFinite(parsed) || parsed < min || parsed > max);

  const commit = async () => {
    if (draft === null || invalid || busy) return;
    setBusy(true);
    const ok = await onCommit(parsed);
    setBusy(false);
    if (ok) setDraft(null);
  };
  return (
    <form className="field" onSubmit={(e) => { e.preventDefault(); void commit(); }}>
      <label htmlFor={id}>{label}</label>
      <div className="entry">
        <input
          id={id} inputMode="decimal" autoComplete="off" disabled={disabled} aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-hint` : undefined}
          value={draft ?? value.toFixed(digits)}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { setDraft(null); e.currentTarget.blur(); }
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            const base = draft === null || invalid ? value : parsed;
            const next = base + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
            setDraft(Math.min(max, Math.max(min, next)).toFixed(digits));
          }}
        />
        <span className="unit">{unit}</span>
        <button type="submit" disabled={disabled || draft === null || invalid || busy}>Set</button>
      </div>
      {invalid && <p id={`${id}-hint`} className="hint">Enter {min} to {max} {unit}</p>}
    </form>
  );
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current!.open) ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
