export const LOGO_MARK_SIZE = 28;

/** The real logo, used as supplied (ADR 0054). */
export function LogoMark({ size = LOGO_MARK_SIZE, className = '' }: { size?: number; className?: string }) {
  return (
    <img
      src="/logo.png"
      alt=""
      aria-hidden
      width={size}
      height={size}
      className={`shrink-0 ${className}`}
      style={{ width: size, height: size, borderRadius: size * 0.24 }}
    />
  );
}
