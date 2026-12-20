/**
 * The chevron that opens into an arrow when its link is hovered (transitions.dev learn-more).
 * Put `t-learn` on the link; add `t-learn-back` to point it left.
 */
export function LearnArrow({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden className={`t-learn-chevron align-[-0.12em] ${className}`}>
      <svg
        viewBox="0 0 16 16"
        width="1em"
        height="1em"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      >
        <path className="t-learn-arm t-learn-arm-top" d="M6 4L10 8" />
        <path className="t-learn-arm t-learn-arm-bot" d="M10 8L6 12" />
      </svg>
    </span>
  );
}
