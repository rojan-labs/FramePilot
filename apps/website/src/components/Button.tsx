import Link from 'next/link';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost';
type Size = 'sm' | 'md' | 'lg';

/**
 * Buttons are keys: an ink cap with a lit top edge that lifts a pixel under the pointer and gives
 * when pressed (the shared `press` system in globals.css). Orange is the grease pencil, so no
 * button is filled with it.
 */
const base =
  'press group/btn relative inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium ' +
  'disabled:pointer-events-none disabled:opacity-45 select-none';

const variants: Record<Variant, string> = {
  primary:
    'bg-fg text-canvas shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_0_rgba(0,0,0,0.5),0_6px_14px_-6px_rgba(23,20,15,0.5)] ' +
    'hover:-translate-y-px hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_2px_0_rgba(0,0,0,0.5),0_12px_22px_-8px_rgba(23,20,15,0.55)] ' +
    // Pressed, the key sits back down: no lift, a shorter shadow.
    'active:translate-y-0 active:shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_1px_0_rgba(0,0,0,0.5),0_3px_8px_-4px_rgba(23,20,15,0.5)]',
  secondary:
    'border border-line-strong bg-transparent text-fg hover:border-fg hover:bg-panel/60 active:bg-panel',
  ghost: 'text-fg-secondary hover:bg-panel/60 hover:text-fg active:bg-panel',
};

/* A trailing icon gets 2px less padding on its side, or it looks pushed outward (better-ui). */
const sizes: Record<Size, string> = {
  sm: 'h-9 rounded-[9px] px-3.5 text-[13px] has-[>svg:last-child]:pr-3',
  md: 'h-10 rounded-[10px] px-4 text-[13.5px] has-[>svg:last-child]:pr-3.5',
  lg: 'h-12 rounded-[12px] px-5.5 text-[15px] has-[>svg:last-child]:pr-5',
};

interface CommonProps {
  variant?: Variant;
  size?: Size;
  className?: string;
  children: ReactNode;
}

type ButtonAsButton = CommonProps & ComponentPropsWithoutRef<'button'> & { href?: undefined };
type ButtonAsLink = CommonProps & {
  href: string;
  external?: boolean;
  /** Save the link instead of opening it, for an installer file. Implies the same tab. */
  download?: string;
  onClick?: () => void;
};

export function Button(props: ButtonAsButton | ButtonAsLink) {
  const { variant = 'primary', size = 'md', className = '', children } = props;
  const cls = `${base} ${variants[variant]} ${sizes[size]} ${className}`;

  if ('href' in props && props.href) {
    const { href, external, download, onClick } = props;
    const isExternal = external ?? /^(https?:|mailto:)/.test(href);

    if (download) {
      return (
        <a href={href} download={download} className={cls} onClick={onClick}>
          {children}
        </a>
      );
    }

    if (isExternal) {
      return (
        <a
          href={href}
          className={cls}
          onClick={onClick}
          target={href.startsWith('mailto:') ? undefined : '_blank'}
          rel="noopener noreferrer"
        >
          {children}
        </a>
      );
    }

    return (
      <Link href={href} className={cls} onClick={onClick}>
        {children}
      </Link>
    );
  }

  const {
    variant: _variant,
    size: _size,
    className: _className,
    children: _children,
    ...rest
  } = props as ButtonAsButton;
  return (
    <button className={cls} {...rest}>
      {children}
    </button>
  );
}
