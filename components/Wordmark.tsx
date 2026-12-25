import icon from '@/assets/icon.svg';
import { APP_NAME } from '@/lib/constants';
import { cn } from '@/lib/utils';

/** The icon and the name, as one heading-sized line. */
export function Wordmark({ as: Tag = 'h1', className }: { as?: 'h1' | 'div'; className?: string }) {
  return (
    <Tag className={cn('flex items-center gap-2 text-lg font-semibold leading-none', className)}>
      <img src={icon} alt="" className="size-5" />
      <span className="translate-y-px">{APP_NAME}</span>
    </Tag>
  );
}
