export interface Choice<T> {
  value: T;
  label: string;
}

interface ChoiceGroupProps<T> {
  label: string;
  hint?: string;
  options: readonly Choice<T>[];
  value: T;
  onChange: (value: T) => void;
  focusLeft?: string;
  initialFocus?: boolean;
}

/** A labelled row of pills where one is selected. Each pill is a D-pad stop. */
export function ChoiceGroup<T extends string | number | boolean>({
  label,
  hint,
  options,
  value,
  onChange,
  focusLeft,
  initialFocus,
}: ChoiceGroupProps<T>) {
  return (
    <div className="choice-group" role="group" aria-label={label}>
      <div className="choice-label">{label}</div>
      {hint && <div className="choice-hint">{hint}</div>}
      <div className="choice-row">
        {options.map((option, index) => (
          <button
            key={String(option.value)}
            type="button"
            data-focusable="true"
            data-focus-left={index === 0 ? focusLeft : undefined}
            data-focus-initial={(initialFocus && index === 0) || undefined}
            className="choice"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
