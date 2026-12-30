// A list typed as tags: Enter or a comma adds one, Backspace in the empty box removes the last.
import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useFieldProps } from './form';

export function TagInput({
  value,
  onChange,
  suggestions,
  className,
  ...props
}: { value: readonly string[]; onChange: (tags: string[]) => void; suggestions?: readonly string[] } & Pick<React.InputHTMLAttributes<HTMLInputElement>, 'placeholder' | 'aria-label' | 'className'>) {
  const [text, setText] = React.useState('');
  const input = React.useRef<HTMLInputElement>(null);
  const listId = React.useId();
  const field = useFieldProps<{ id?: string; 'aria-label'?: string; 'aria-describedby'?: string; 'aria-invalid'?: React.AriaAttributes['aria-invalid'] }>(props);

  /** Adds everything before the last separator, or all of it; the same tag twice is kept once. */
  function add(raw: string, all = true) {
    const parts = raw.split(/[,;\n\t]+/);
    const rest = all ? '' : (parts.pop() ?? '');
    const next = [...value];
    for (const p of parts.map((x) => x.trim())) if (p && !next.some((t) => t.toLowerCase() === p.toLowerCase())) next.push(p);
    if (next.length !== value.length) onChange(next);
    setText(rest.trimStart());
  }

  return (
    <div
      className={cn('flex min-h-9 w-full cursor-text flex-wrap items-center gap-1 rounded-md border border-input bg-surface px-1.5 py-1 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-ring', className)}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        input.current?.focus();
      }}
    >
      {value.map((tag) => (
        <span key={tag} className="inline-flex max-w-full items-center rounded-sm bg-muted pl-2 text-sm">
          <span className="truncate">{tag}</span>
          <button
            type="button"
            aria-label={`Remove ${tag}`}
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 [&_svg]:size-3"
            onClick={() => {
              onChange(value.filter((t) => t !== tag));
              input.current?.focus();
            }}
          >
            <X />
          </button>
        </span>
      ))}
      <input
        {...field}
        ref={input}
        value={text}
        {...(suggestions ? { list: listId } : {})}
        className="h-6 min-w-24 flex-1 bg-transparent px-1.5 text-sm placeholder:text-muted-foreground focus-visible:outline-none"
        onChange={(e) => (/[,;\n\t]/.test(e.target.value) ? add(e.target.value, false) : setText(e.target.value))}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData('text');
          if (!/[,;\n\t]/.test(pasted)) return;
          e.preventDefault();
          add(text + pasted);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            add(text);
          } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => add(text)}
      />
      {suggestions ? (
        <datalist id={listId}>
          {suggestions
            .filter((s) => !value.includes(s))
            .map((s) => (
              <option key={s} value={s} />
            ))}
        </datalist>
      ) : null}
    </div>
  );
}
