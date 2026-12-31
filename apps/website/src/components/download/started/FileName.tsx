import { splitFileName } from '@/lib/download-started';

/** A file name that, short of room, loses its middle and keeps its architecture and type. */
export function FileName({ name, className = '' }: { name: string; className?: string }) {
  const { head, tail } = splitFileName(name);
  return (
    <span className={`inline-flex min-w-0 max-w-full whitespace-nowrap ${className}`}>
      <span className="sr-only">{name}</span>
      <span aria-hidden className="truncate">
        {head}
      </span>
      <span aria-hidden className="shrink-0">
        {tail}
      </span>
    </span>
  );
}
