import * as React from 'react';
import { cn } from '@/lib/utils';

const fieldBase =
  'w-full rounded-md border border-input bg-surface px-3 py-1.5 text-sm placeholder:text-muted-foreground focus-visible:outline-offset-0 disabled:opacity-50 aria-invalid:border-needs';

/** Set by Field, so the control inside it is connected to its label and hint without passing ids around. */
const FieldContext = React.createContext<{ id: string; describedBy?: string; invalid?: boolean } | null>(null);

export function useFieldProps<P extends { id?: string; 'aria-label'?: string; 'aria-describedby'?: string; 'aria-invalid'?: React.AriaAttributes['aria-invalid'] }>(props: P): P {
  const field = React.useContext(FieldContext);
  if (!field || props['aria-label']) return props;
  return { ...props, id: props.id ?? field.id, 'aria-describedby': props['aria-describedby'] ?? field.describedBy, 'aria-invalid': props['aria-invalid'] ?? field.invalid };
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => (
  <input ref={ref} className={cn(fieldBase, 'h-9', className)} {...useFieldProps(props)} />
));
Input.displayName = 'Input';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...props }, ref) => (
  <textarea ref={ref} className={cn(fieldBase, 'min-h-20', className)} {...useFieldProps(props)} />
));
Textarea.displayName = 'Textarea';

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...props }, ref) => (
  <select ref={ref} className={cn(fieldBase, 'h-9', className)} {...useFieldProps(props)} />
));
Select.displayName = 'Select';

/**
 * Label + control + optional hint, stacked. Holds one control, which gets the label. With several controls, set
 * `group` and give each of them its own aria-label.
 */
export function Field({
  label,
  hint,
  missing = false,
  problem,
  children,
  className,
  group = false,
}: {
  label: string;
  hint?: React.ReactNode;
  /** Still to be filled in; nothing is wrong yet. */
  missing?: boolean;
  /** What has to be fixed before this can be saved. */
  problem?: string | undefined;
  children: React.ReactNode;
  className?: string;
  group?: boolean;
}) {
  const id = React.useId();
  const note = problem ?? (missing ? 'Not filled in yet' : undefined);
  const hintId = hint ? `${id}-hint` : undefined;
  const noteId = note ? `${id}-note` : undefined;
  const describedBy = [noteId, hintId].filter(Boolean).join(' ') || undefined;
  const text = 'text-sm font-medium leading-none';
  return (
    <div className={cn('flex flex-col gap-1.5', className)} {...(group ? { role: 'group', 'aria-labelledby': `${id}-label` } : {})}>
      {group ? (
        <span id={`${id}-label`} className={text}>
          {label}
        </span>
      ) : (
        <label htmlFor={id} className={text}>
          {label}
        </label>
      )}
      <FieldContext.Provider value={group ? null : { id, ...(describedBy ? { describedBy } : {}), ...(problem ? { invalid: true } : {}) }}>{children}</FieldContext.Provider>
      {note ? (
        <p id={noteId} className="text-xs text-needs">
          {note}
        </p>
      ) : null}
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** On/off setting that applies as one choice; a native checkbox underneath. */
export function Switch({ label, className, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'role'> & { label: React.ReactNode }) {
  return (
    <label className={cn('flex cursor-pointer items-center gap-2 text-sm', className)}>
      <input
        type="checkbox"
        role="switch"
        className="relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full border border-input bg-surface transition-colors before:absolute before:left-0.5 before:top-1/2 before:size-3.5 before:-translate-y-1/2 before:rounded-full before:bg-input before:transition-transform checked:border-primary checked:bg-primary checked:before:translate-x-4 checked:before:bg-primary-foreground disabled:opacity-50"
        {...props}
      />
      <span>{label}</span>
    </label>
  );
}

/** A few options side by side, one chosen; native radio buttons, so arrow keys work. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string; icon?: React.ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = React.useId();
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex w-fit rounded-md border border-input bg-surface p-0.5', className)}>
      {options.map((o) => (
        <label
          key={o.value}
          className="relative flex h-7 items-center gap-1.5 rounded-sm px-3 text-xs font-medium hover:bg-muted has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring [&_svg]:size-4"
        >
          <input
            type="radio"
            name={name}
            checked={value === o.value}
            onChange={() => onChange(o.value)}
            className="absolute inset-0 cursor-pointer appearance-none focus-visible:outline-none"
          />
          {o.icon}
          {o.label}
        </label>
      ))}
    </div>
  );
}
