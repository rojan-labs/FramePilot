/** The footage: a person at a desk, drawn rather than photographed. */
export function Footage() {
  return (
    <svg
      viewBox="0 0 480 270"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden
      className="absolute inset-0 size-full"
    >
      <defs>
        <linearGradient id="fp-wall" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3b4856" />
          <stop offset="1" stopColor="#161b22" />
        </linearGradient>
        <radialGradient id="fp-lamp" cx="0.14" cy="0.2" r="0.6">
          <stop offset="0" stopColor="#ffb86e" stopOpacity="0.6" />
          <stop offset="1" stopColor="#ffb86e" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="fp-floor" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.45" />
        </linearGradient>
      </defs>
      <rect width="480" height="270" fill="url(#fp-wall)" />
      <rect width="480" height="270" fill="url(#fp-lamp)" />

      {/* Lamp */}
      <path d="M62 118 L62 74" stroke="#0e1116" strokeWidth="4" strokeLinecap="round" />
      <path d="M40 74 L84 74 L74 44 L50 44 Z" fill="#ffd9a6" />

      {/* Shelf */}
      <rect x="318" y="84" width="140" height="5" rx="2.5" fill="#0e1116" />
      <rect x="332" y="52" width="12" height="32" rx="2" fill="#c8553d" />
      <rect x="346" y="46" width="9" height="38" rx="2" fill="#e9dcc3" />
      <rect x="357" y="58" width="14" height="26" rx="2" fill="#3f6f73" />
      <rect x="420" y="64" width="22" height="20" rx="4" fill="#b9a48a" />
      <path
        d="M431 64 C 424 46, 414 44, 411 34 M431 64 C 432 46, 442 40, 448 30 M431 64 C 430 48, 431 40, 429 28"
        stroke="#5f9a72"
        strokeWidth="5"
        strokeLinecap="round"
        fill="none"
      />

      {/* Person */}
      <path d="M126 270 C 130 212, 174 188, 240 188 C 306 188, 350 212, 354 270 Z" fill="#e5670a" />
      <path d="M216 170 L264 170 L268 198 C 258 214, 222 214, 212 198 Z" fill="#d49c76" />
      <path d="M212 198 C 224 216, 256 216, 268 198" stroke="#c95704" strokeWidth="7" fill="none" strokeLinecap="round" />
      <ellipse cx="240" cy="130" rx="43" ry="50" fill="#ecba92" />
      <path
        d="M196 132 C 186 86, 220 66, 246 68 C 280 70, 296 98, 285 134 C 280 110, 264 96, 238 98 C 218 99, 203 110, 196 132 Z"
        fill="#2a1c15"
      />
      {/* Headphones */}
      <path d="M194 132 C 188 70, 292 70, 287 132" stroke="#0e1116" strokeWidth="7" fill="none" strokeLinecap="round" />
      <rect x="184" y="120" width="16" height="34" rx="8" fill="#0e1116" />
      <rect x="280" y="120" width="16" height="34" rx="8" fill="#0e1116" />

      {/* Mic on a boom */}
      <path d="M0 254 L 112 178 L 160 186" stroke="#0b0d10" strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="154" y="166" width="30" height="46" rx="15" fill="#171a20" stroke="#4a515c" strokeWidth="2" transform="rotate(12 169 189)" />

      <rect width="480" height="270" fill="url(#fp-floor)" />
    </svg>
  );
}
