import type { CSSProperties, ReactNode } from 'react';

/** The header every route outside the landing page shares. Its lines rise in one after another. */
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
      <div className="reveal flex flex-wrap items-center justify-between gap-3">
        <p className="label">{eyebrow}</p>
        {meta && <div className="label">{meta}</div>}
      </div>
      <h1
        className={`reveal mt-5 ${size === 'lg' ? 'display-lg' : 'display-md'}`}
        style={{ '--i': 1 } as CSSProperties}
      >
        {title}
      </h1>
      {description && (
        <p className="reveal lede mt-5 max-w-[46ch]" style={{ '--i': 2 } as CSSProperties}>
          {description}
        </p>
      )}
      {children && (
        <div className="reveal" style={{ '--i': 3 } as CSSProperties}>
          {children}
        </div>
      )}
    </header>
  );
}
