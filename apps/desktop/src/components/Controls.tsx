import { useEffect, useState, type ReactNode } from 'react';
import { cn, threadLabel } from '../lib/format';
import { switchTab } from './Motion';
import { Select } from './Select';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'gold';

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  children,
  className,
  ...rest
}: {
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  icon?: ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>): JSX.Element {
  return (
    <button type="button" className={cn('btn', `btn-${variant}`, `btn-${size}`, className)} {...rest}>
      {icon ? <span className="btn-icon">{icon}</span> : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}): JSX.Element {
  return (
    <section className={cn('panel', className)}>
      {title || actions ? (
        <header className="panel-head">
          <div>
            {title ? <h3 className="panel-title">{title}</h3> : null}
            {subtitle ? <p className="panel-sub">{subtitle}</p> : null}
          </div>
          {actions ? <div className="panel-actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cn('panel-body', flush && 'panel-body-flush')}>{children}</div>
    </section>
  );
}

export function Field({
  label,
  hint,
  children,
  inline,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  inline?: boolean;
}): JSX.Element {
  return (
    <label className={cn('field', inline && 'field-inline')}>
      <span className="field-label">{label}</span>
      <span className="field-control">{children}</span>
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function NumberField({
  label,
  value,
  min,
  max,
  step = 0.05,
  displayDecimals,
  unit,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  displayDecimals?: number;
  unit?: string;
  onChange: (value: number) => void;
  disabled?: boolean;
}): JSX.Element {
  const format = (input: number): string => (Number.isFinite(input) ? String(Number(input.toFixed(3))) : '0');
  const [draft, setDraft] = useState(() => format(value));
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(format(value));
      setError(null);
    }
  }, [value]);

  const commit = (): void => {
    const raw = draft.trim();
    if (raw === '') {
      // Clearing the field never jumps to min; the user can keep typing or blur to restore.
      setError('请输入数值');
      return;
    }
    const next = Number(raw.replace(',', '.'));
    if (!Number.isFinite(next)) {
      setError('请输入有效数字');
      return;
    }
    if (next < min || next > max) {
      setError(`范围 ${min}–${max}${unit ? ` ${unit}` : ''}`);
      return;
    }
    setError(null);
    setDraft(format(next));
    if (Math.abs(next - value) > 1e-9) onChange(next);
  };

  return (
    <Field
      label={label}
      hint={error ? `${error}${unit ? ` · 单位：${unit}` : ''}` : unit ? `单位：${unit}` : undefined}
      inline
    >
      <div className="number-field-wrap">
        <input
          className={cn('input', error && 'input--error')}
          type="text"
          inputMode="decimal"
          value={!focused && !error && displayDecimals !== undefined && draft === format(value)
            ? String(Number(value.toFixed(displayDecimals))) : draft}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          onFocus={() => setFocused(true)}
          onChange={(event) => {
            // Only update the local draft. A transaction/version is created once on blur/Enter.
            setDraft(event.target.value);
            setError(null);
          }}
          onBlur={() => {
            setFocused(false);
            commit();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setError(null);
              setDraft(format(value));
            }
          }}
        />
        {error ? <small className="field-error" role="alert">{error}</small> : null}
      </div>
    </Field>
  );
}

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  onBlur,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onBlur?: () => void;
  hint?: string;
}): JSX.Element {
  return (
    <Field label={label} hint={hint} inline>
      <input
        className="input"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </Field>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  hint,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
  hint?: string;
}): JSX.Element {
  return (
    <Field label={label} hint={hint} inline>
      <Select
        className="input select"
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  ariaLabel?: string;
}): JSX.Element {
  return (
    <div className="segmented" role="tablist" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          className={cn('segmented-item', value === option.value && 'is-active')}
          onClick={() => value === option.value ? onChange(option.value) : switchTab('preview', () => onChange(option.value))}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
}): JSX.Element {
  return (
    <label className={cn('toggle', disabled && 'is-disabled')}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="toggle-track">
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-label">{label}</span>
    </label>
  );
}

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'fail' | 'info';
  children: ReactNode;
}): JSX.Element {
  return <span className={cn('badge', `badge-${tone}`)}>{children}</span>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }): JSX.Element {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {hint ? <span className="stat-hint">{hint}</span> : null}
    </div>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }): JSX.Element {
  return (
    <div className="progress-wrap" aria-label={label ?? '进度'}>
      <div className="progress-track">
        <div className="progress-fill" style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} />
      </div>
      {label ? <span className="progress-label">{label}</span> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div className="empty-state">
      <h4>{title}</h4>
      <p>{description}</p>
      {action}
    </div>
  );
}

export function SwatchRow({
  colors,
  value,
  onChange,
  paletteNames,
  selectedColorId,
  disabled,
}: {
  selectedColorId?: string;
  disabled?: boolean;
  colors: Array<{ id: string; hex: string; name?: string }>;
  value: string;
  onChange: (hex: string, id: string) => void;
  paletteNames?: boolean;
}): JSX.Element {
  return (
    <div className="swatch-row">
      {colors.map((color) => {
        const selected = selectedColorId ? selectedColorId === color.id : value.toLowerCase() === color.hex.toLowerCase();
        return (
          <button
            key={color.id}
            type="button"
            className={cn('swatch', selected && 'is-active')}
            disabled={disabled}
            style={{ backgroundColor: color.hex }}
            aria-pressed={selected}
            title={paletteNames ? threadLabel(color) : color.hex}
            aria-label={color.name ?? color.hex}
            onClick={() => onChange(color.hex, color.id)}
          />
        );
      })}
    </div>
  );
}
