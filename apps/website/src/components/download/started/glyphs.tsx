/*
 * Drawn objects of the walkthrough's desktop. Everything takes its size from the box it is put in.
 */

/** A disk image, as macOS shows one: a drive seen from slightly above. */
export function DiskGlyph() {
  return (
    <svg viewBox="0 0 40 40" className="block size-full">
      <defs>
        <linearGradient id="wt-disk-top" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f4f4f5" />
          <stop offset="1" stopColor="#c9cacd" />
        </linearGradient>
        <linearGradient id="wt-disk-front" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#aeb0b4" />
          <stop offset="1" stopColor="#85878c" />
        </linearGradient>
      </defs>
      <path d="M8.2 6.5h23.6c1 0 1.8.7 2 1.6L37 28.5H3L6.2 8.100c.2-.9 1-1.600 2-1.600Z" fill="url(#wt-disk-top)" stroke="#8f9196" strokeWidth=".7" />
      <path d="M3 28.300h34v4.500a2.400 2.400 0 0 1-2.400 2.400H5.400A2.400 2.400 0 0 1 3 32.800Z" fill="url(#wt-disk-front)" stroke="#74767b" strokeWidth=".7" />
      <circle cx="32.600" cy="31.800" r="1.100" fill="#9ff0b4" />
      <path d="M20 10.800v10.400M15.400 17l4.600 4.700 4.600-4.700" fill="none" stroke="#5d6066" strokeWidth="2.600" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The Applications folder. */
export function ApplicationsGlyph() {
  return (
    <svg viewBox="0 0 80 72" className="block size-full">
      <defs>
        <linearGradient id="wt-folder" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7cc7f7" />
          <stop offset="1" stopColor="#4fa9ea" />
        </linearGradient>
      </defs>
      <path d="M4 14c0-4 2.500-6.500 6.500-6.500h16c2.200 0 3.600.7 5 2.200l3 3.300h35c4 0 6.500 2.500 6.500 6.500V30H4Z" fill="#3a92d6" />
      <path d="M4 25c0-3.600 2.200-5.800 5.800-5.800h60.400c3.600 0 5.800 2.200 5.800 5.800v33c0 4-2.500 6.500-6.500 6.500h-59C6.500 64.500 4 62 4 58Z" fill="url(#wt-folder)" />
      <path d="M4.500 25.200c0-3.400 2-5.500 5.300-5.500h60.400c3.300 0 5.300 2.100 5.300 5.500" fill="none" stroke="#b5e2ff" strokeWidth="1" opacity=".8" />
      <g fill="none" stroke="#2c7fc0" strokeWidth="3.600" strokeLinecap="round">
        <path d="m41.500 30.500-11 20M38.500 30.500l11 20M27 45.500h26" />
      </g>
    </svg>
  );
}

/** The pointer: ink with a white edge on macOS, white with an ink edge on Windows. */
export function PointerGlyph({ inverted }: { inverted: boolean }) {
  return (
    <svg viewBox="-2 -2 18 25" className="block size-full overflow-visible" style={{ filter: 'drop-shadow(0 1px 1.500px rgba(0,0,0,.35))' }}>
      <path
        d="M0 0v16.700l3.900-3.700 2.500 6 3.200-1.300-2.500-5.900h5.500Z"
        fill={inverted ? '#ffffff' : '#111111'}
        stroke={inverted ? '#111111' : '#ffffff'}
        strokeWidth="1.300"
        strokeLinejoin="round"
        paintOrder="stroke"
      />
    </svg>
  );
}
