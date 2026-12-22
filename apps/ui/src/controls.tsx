import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { t } from './i18n';
import { hideNote, isHidden, type Note } from './preferences';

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
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Changed elsewhere, such as by a preset: an old draft would look like the active setting.
    if (document.activeElement !== input.current) setDraft(null);
  }, [value]);
  const parsed = Number((draft ?? '').replace(',', '.'));
  const invalid = draft !== null && (draft.trim() === '' || !Number.isFinite(parsed) || parsed < min || parsed > max);

  const commit = async () => {
    if (draft === null || invalid || busy) return;
    setBusy(true);
    const ok = await onCommit(parsed);
    setBusy(false);
    // Keep anything typed while this was being sent.
    if (ok) setDraft((now) => (now === draft ? null : now));
  };
  return (
    <form className="field" onSubmit={(e) => { e.preventDefault(); void commit(); }}>
      <label htmlFor={id}>{label}</label>
      <div className="entry" dir="ltr">
        <input
          ref={input} id={id} inputMode="decimal" autoComplete="off" disabled={disabled} aria-invalid={invalid}
          aria-describedby={draft !== null ? `${id}-hint` : undefined}
          value={draft ?? value.toFixed(digits)}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // An unsent edit is cancelled first. Without one, Esc reaches the app and turns the output off.
            if (e.key === 'Escape') { if (draft !== null) e.stopPropagation(); setDraft(null); e.currentTarget.blur(); }
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            const base = draft === null || invalid ? value : parsed;
            const next = base + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
            setDraft(Math.min(max, Math.max(min, next)).toFixed(digits));
          }}
        />
        <span className="unit">{unit}</span>
        <button type="submit" disabled={disabled || draft === null || invalid || busy}>{t('Set')}</button>
      </div>
      {invalid ? <p id={`${id}-hint`} className="hint">{t('Enter {min} to {max}', { min, max: `${max} ${unit}`.trim() })}</p>
        : draft !== null && !busy && <p id={`${id}-hint`} className="note">{t('Not set yet. Now {value}', { value: `${value.toFixed(digits)} ${unit}`.trim() })}</p>}
    </form>
  );
}

/** A message the user can put away. The children get the button, so it can sit beside other actions. */
export function Hideable({ note, children }: { note: Note; children: (button: (className?: string) => ReactNode) => ReactNode }) {
  const [gone, setGone] = useState(() => isHidden(note));
  if (gone) return null;
  return children((className) => <button className={className} onClick={() => { hideNote(note); setGone(true); }}>{t('Hide')}</button>);
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    // showModal focuses the first button, which is not always the safe one.
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => opener?.focus();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
