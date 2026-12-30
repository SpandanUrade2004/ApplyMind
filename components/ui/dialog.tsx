// Dialog and Drawer on the native <dialog>: the browser traps focus, closes on Escape and gives focus back.
import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button, type ButtonProps } from './button';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  /** Buttons at the bottom. */
  footer?: React.ReactNode;
}

function Modal({ open, onClose, title, children, footer, className }: DialogProps & { className: string }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      // React's autoFocus runs before showModal, which then moves the focus to the first button.
      el.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    } else if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Escape says so at once. The close event comes a few milliseconds later, when the dialog may already be open again;
      // it is only for a close the browser did without asking first.
      onCancel={(e) => e.target === e.currentTarget && onClose()}
      onClose={() => open && !ref.current?.open && onClose()}
      // Only the dialog itself, not its content, is hit when the backdrop is pressed.
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      className={cn('border bg-surface p-0 text-foreground backdrop:bg-backdrop', className)}
    >
      {open ? (
        <div className="flex max-h-[inherit] flex-col">
          <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
            <h2 id={titleId} className="min-w-0 text-base font-semibold">
              {title}
            </h2>
            <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
              <X />
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3">{footer}</div> : null}
        </div>
      ) : null}
    </dialog>
  );
}

export function Dialog(props: DialogProps) {
  return <Modal {...props} className="m-auto max-h-[85vh] overflow-hidden w-[min(28rem,calc(100vw-2rem))] rounded-md" />;
}

/** Slides over the right edge, full height, for details of one row. */
export function Drawer(props: DialogProps) {
  return <Modal {...props} className="my-0 ml-auto mr-0 h-dvh max-h-none w-[min(28rem,100vw)] max-w-none [&>div]:h-full" />;
}

/** Asks before something that cannot be undone. Cancel comes first, so it has the focus. */
export function ConfirmDialog({
  confirmLabel,
  variant = 'destructive',
  onConfirm,
  ...props
}: Omit<DialogProps, 'footer'> & { confirmLabel: string; variant?: ButtonProps['variant']; onConfirm: () => void }) {
  return (
    <Dialog
      {...props}
      footer={
        <>
          <Button variant="outline" data-autofocus onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            variant={variant}
            onClick={() => {
              props.onClose();
              onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    />
  );
}
