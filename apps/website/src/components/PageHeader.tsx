import type { ReactNode } from 'react';

/** The header every route outside the landing page shares. */
export function PageHeader({
  eyebrow,
  title,
  description,
  meta,
  children,
  size = 'lg',
}: {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  /** Right-hand detail: dates, counts, reading time. */
  meta?: ReactNode;
  children?: ReactNode;
  size?: 'lg' | 'md';
}) {
  return (
    <header>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="label">{eyebrow}</p>
        {meta && <div className="label">{meta}</div>}
      </div>
      <h1 className={`mt-5 ${size === 'lg' ? 'display-lg' : 'display-md'}`}>{title}</h1>
      {description && <p className="lede mt-5 max-w-[46ch]">{description}</p>}
      {children}
    </header>
  );
}
