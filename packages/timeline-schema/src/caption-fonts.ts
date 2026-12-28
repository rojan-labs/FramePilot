/**
 * Canonical bundled caption-font catalog.
 *
 * Every entry maps a user-facing family to the files shipped in both preview
 * and export runtimes. The generator derives the web @font-face sheet and
 * Python manifest from this data so a font choice never depends on what
 * happens to be installed on the editor's machine.
 *
 * LICENSING: every bundled face is SIL Open Font License 1.1 (`OFL-*.txt`) or
 * Apache 2.0 (`Apache-*.txt`), both of which permit redistribution inside the
 * app and use in exported video. The license text ships next to each face.
 * Commercial faces (Gilroy, Proxima Nova, The Bold Font, …) cannot be bundled:
 * their licences do not allow redistributing the file to every user.
 *
 * Weight ranges are read from the font files themselves (the variable `wght`
 * axis, or the OS/2 weight class of each static file), capped to the schema's
 * 100–900. A static family with a `boldFile` draws it at `fontWeight >= 600`
 * in both renderers; a single-file family draws its one face at every weight
 * (the preview disables synthetic bold/italic so it cannot fake a heavier
 * face the export does not have — see `captionPreview.ts#captionLineCss`).
 *
 * Variable families with axes besides `wght` (optical size, width, softness)
 * are drawn at those axes' DEFAULT values in both renderers: Pillow sets only
 * `wght`, and the preview turns off automatic optical sizing to match.
 *
 * SCRIPTS are measured from the files too (`engine/python/framepilot_engine/render/
 * font_coverage.py`, re-checked by `tests/test_caption_font_scripts.py`): a family lists a
 * script only when every file it ships maps that script's whole core alphabet. Neither
 * renderer falls back to another face per glyph in the export — a letter the face lacks is
 * drawn as a missing-glyph box — so this is what the caption tools warn from.
 */
export type CaptionFontCategory = 'sans' | 'display' | 'serif' | 'mono' | 'handwritten';

/**
 * The writing systems the catalog records coverage for, in display order. `latin` is the
 * ASCII letters plus Western European accents; `latin-ext` is Central European, Baltic and
 * Turkish (Latin Extended-A); `cjk` is kana plus common ideographs.
 */
export const CAPTION_FONT_SCRIPTS = [
  'latin',
  'latin-ext',
  'cyrillic',
  'greek',
  'devanagari',
  'bengali',
  'arabic',
  'hebrew',
  'thai',
  'cjk',
] as const;

export type CaptionFontScript = (typeof CAPTION_FONT_SCRIPTS)[number];

export interface CaptionFontFamily {
  readonly family: string;
  readonly category: CaptionFontCategory;
  /**
   * What the face is and what it suits, in one phrase: classification, feel, the work it
   * fits. The AI chooses a typeface by reading this (`discover_text_overlay_styles` with
   * `fonts`); a bare list of 92 names left it choosing the one it already knew (ADR 0202).
   */
  readonly character: string;
  /** One or two catalog families that set well beside this one, e.g. headline over body. */
  readonly pairsWith: readonly string[];
  readonly file: string;
  readonly variable: boolean;
  readonly minWeight: number;
  readonly maxWeight: number;
  readonly boldFile?: string;
  readonly italicFile?: string;
  /** The scripts every file of the family can draw — measured, never guessed (see above). */
  readonly scripts: readonly CaptionFontScript[];
}

export const CAPTION_FONT_CATALOG: readonly CaptionFontFamily[] = [
  {
    family: 'Inter',
    category: 'sans',
    character:
      'Neo-grotesque drawn for screens; neutral, precise, invisible. Explainers, UI-style labels, body text and subtitles.',
    pairsWith: ['Playfair Display', 'Fraunces'],
    file: 'Inter-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  },
  {
    family: 'Montserrat',
    category: 'sans',
    character:
      'Wide geometric sans after Buenos Aires signage; confident, friendly-corporate. Headlines, tracked-caps kickers, social.',
    pairsWith: ['Lora', 'Playfair Display'],
    file: 'Montserrat-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Roboto',
    category: 'sans',
    character:
      'Neo-grotesque with a mechanical skeleton; plain, functional, familiar. Utility labels, data, product UI.',
    pairsWith: ['Roboto Slab', 'Merriweather'],
    file: 'Roboto-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  },
  {
    family: 'Open Sans',
    category: 'sans',
    character:
      'Humanist sans with open shapes; legible, warm-neutral. Longer lines, education, corporate.',
    pairsWith: ['Merriweather', 'Lora'],
    file: 'OpenSans-Variable.ttf',
    variable: true,
    minWeight: 300,
    maxWeight: 800,
    scripts: ['latin', 'latin-ext', 'cyrillic', 'greek', 'hebrew'],
  },
  {
    family: 'Lato',
    category: 'sans',
    character:
      'Semi-rounded humanist sans; warm, calm, serious but friendly. Corporate, wellness, interview text.',
    pairsWith: ['Playfair Display', 'Merriweather'],
    file: 'Lato-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'Lato-Bold.ttf',
    scripts: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  },
  {
    family: 'Raleway',
    category: 'sans',
    character:
      'Elegant geometric sans, hairline to black; airy and upscale at light weights. Fashion, lifestyle, events.',
    pairsWith: ['Playfair Display', 'Bodoni Moda'],
    file: 'Raleway-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Figtree',
    category: 'sans',
    character:
      'Clean geometric sans; crisp, contemporary, approachable. Product, tech and app promos.',
    pairsWith: ['Instrument Serif', 'Fraunces'],
    file: 'Figtree-Variable.ttf',
    variable: true,
    minWeight: 300,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Manrope',
    category: 'sans',
    character:
      'Modern grotesque with geometric touches; technical, tidy, startup. SaaS, fintech, data callouts.',
    pairsWith: ['Fraunces', 'JetBrains Mono'],
    file: 'Manrope-Variable.ttf',
    variable: true,
    minWeight: 200,
    maxWeight: 800,
    scripts: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  },
  {
    family: 'Poppins',
    category: 'sans',
    character:
      'Geometric sans built on near-perfect circles; round, upbeat, the default of social media. Creator content, tutorials.',
    pairsWith: ['Lora', 'Pacifico'],
    file: 'Poppins-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'Poppins-Bold.ttf',
    scripts: ['latin', 'latin-ext', 'devanagari'],
  },
  {
    family: 'Nunito',
    category: 'sans',
    character:
      'Sans with fully rounded terminals; soft, kind, gentle. Kids, family, wellness, soft brands.',
    pairsWith: ['Caveat', 'Fredoka'],
    file: 'Nunito-Variable.ttf',
    variable: true,
    minWeight: 200,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Plus Jakarta Sans',
    category: 'sans',
    character:
      'Modern geometric grotesque; polished, optimistic, product-launch. Brand promos, tech, name tags.',
    pairsWith: ['Fraunces', 'Instrument Serif'],
    file: 'PlusJakartaSans-Variable.ttf',
    variable: true,
    minWeight: 200,
    maxWeight: 800,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Outfit',
    category: 'sans',
    character:
      'Light-footed geometric sans; clean, airy, brand-forward. Tech, lifestyle, minimal titles.',
    pairsWith: ['Young Serif', 'DM Serif Display'],
    file: 'Outfit-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Lexend',
    category: 'sans',
    character:
      'Wide sans tuned for reading ease; open, clear, calm. Education, accessibility-minded explainer text.',
    pairsWith: ['Merriweather', 'Space Mono'],
    file: 'Lexend-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Sora',
    category: 'sans',
    character:
      'Geometric sans with squarish, techy details; futuristic yet clean. Crypto, tech, science products.',
    pairsWith: ['JetBrains Mono', 'Fraunces'],
    file: 'Sora-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 800,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Urbanist',
    category: 'sans',
    character:
      'Low-contrast geometric sans; minimal, modernist, urban. Architecture, real estate, fashion.',
    pairsWith: ['Bodoni Moda', 'Instrument Serif'],
    file: 'Urbanist-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin'],
  },
  {
    family: 'DM Sans',
    category: 'sans',
    character:
      'Low-contrast geometric grotesque; compact, quietly modern. Product demos, small text, UI.',
    pairsWith: ['DM Serif Display', 'Instrument Serif'],
    file: 'DMSans-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Space Grotesk',
    category: 'sans',
    character:
      'Grotesque grown from Space Mono, with quirky letters; techy, editorial, indie. Tech, design, music, zines.',
    pairsWith: ['Space Mono', 'Instrument Serif'],
    file: 'SpaceGrotesk-Variable.ttf',
    variable: true,
    minWeight: 300,
    maxWeight: 700,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Rubik',
    category: 'sans',
    character:
      'Sans with slightly rounded corners; chunky, sturdy, playful. Gaming, casual brands, prices, friendly headlines.',
    pairsWith: ['Lora', 'Permanent Marker'],
    file: 'Rubik-Variable.ttf',
    variable: true,
    minWeight: 300,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic', 'arabic', 'hebrew'],
  },
  {
    family: 'Kanit',
    category: 'sans',
    character:
      'Squarish, loopless Thai-Latin sans; sporty and forceful at heavy weights. Fitness, sport, esports.',
    pairsWith: ['Barlow', 'Oswald'],
    file: 'Kanit-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 800,
    boldFile: 'Kanit-ExtraBold.ttf',
    scripts: ['latin', 'latin-ext', 'thai'],
  },
  {
    family: 'Barlow',
    category: 'sans',
    character:
      'Slightly rounded grotesk from California highway signs; sturdy, industrial, sporty. Sport, automotive, outdoor, news bars.',
    pairsWith: ['Barlow Condensed', 'Roboto Slab'],
    file: 'Barlow-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'Barlow-Bold.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'League Spartan',
    category: 'sans',
    character:
      'Bold geometric sans after early European geometrics; strong, constructivist, poster-ready. Campaign titles.',
    pairsWith: ['Libre Baskerville', 'Playfair Display'],
    file: 'LeagueSpartan-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Geist',
    category: 'sans',
    character:
      'Swiss-leaning grotesk from Vercel; minimal, precise, developer-modern. Tech, product, dev tools.',
    pairsWith: ['JetBrains Mono', 'Instrument Serif'],
    file: 'Geist-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Bricolage Grotesque',
    category: 'sans',
    character:
      'Expressive grotesque with ink traps and quirks; characterful, indie, editorial-funky. Culture, creative brands, documentary titles.',
    pairsWith: ['Instrument Serif', 'Space Mono'],
    file: 'BricolageGrotesque-Variable.ttf',
    variable: true,
    minWeight: 200,
    maxWeight: 800,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Fredoka',
    category: 'sans',
    character:
      'Rounded, bubbly sans; cute, toy-like, cheerful. Kids, food, casual gaming, happy callouts.',
    pairsWith: ['Nunito', 'Caveat'],
    file: 'Fredoka-Variable.ttf',
    variable: true,
    minWeight: 300,
    maxWeight: 700,
    scripts: ['latin', 'hebrew'],
  },
  {
    family: 'Quicksand',
    category: 'sans',
    character:
      'Light rounded geometric sans; gentle, airy, soft. Wellness, baby, beauty, calm labels.',
    pairsWith: ['Playfair Display', 'Dancing Script'],
    file: 'Quicksand-Variable.ttf',
    variable: true,
    minWeight: 300,
    maxWeight: 700,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Josefin Sans',
    category: 'sans',
    character:
      'Geometric sans with 1920s proportions and a low x-height; elegant, art-deco, vintage. Weddings, boutiques.',
    pairsWith: ['Playfair Display', 'Great Vibes'],
    file: 'JosefinSans-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 700,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Archivo Black',
    category: 'display',
    character:
      'Heavy grotesque; blunt, loud, punchy. Hook text, bold statements, explainers on a highlighter chip.',
    pairsWith: ['Inter', 'Caveat'],
    file: 'ArchivoBlack-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Oswald',
    category: 'display',
    character:
      'Condensed gothic in the Alternate Gothic tradition; tall, urgent, newsy. Headlines, sport, news.',
    pairsWith: ['Lato', 'Merriweather'],
    file: 'Oswald-Variable.ttf',
    variable: true,
    minWeight: 200,
    maxWeight: 700,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Bebas Neue',
    category: 'display',
    character:
      'All-caps condensed display; tall, clean, cinematic-poster. Titles, trailers, big numbers.',
    pairsWith: ['Montserrat', 'Lora'],
    file: 'BebasNeue-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Anton',
    category: 'display',
    character:
      'Heavy condensed impact sans; loud, compressed, thumbnail energy. Hooks, shouted titles, stats. Common, so pick it on purpose.',
    pairsWith: ['Inter', 'Great Vibes'],
    file: 'Anton-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Bangers',
    category: 'display',
    character: 'Slanted comic-book caps; zany, action-packed. Memes, comedy, comic sound effects.',
    pairsWith: ['Fredoka', 'Patrick Hand'],
    file: 'Bangers-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Unbounded',
    category: 'display',
    character:
      'Wide rounded-geometric display; expansive, futuristic, loud. Tech launches, music, bold social hooks.',
    pairsWith: ['Inter', 'Instrument Serif'],
    file: 'Unbounded-Variable.ttf',
    variable: true,
    minWeight: 200,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Syne',
    category: 'display',
    character:
      'Art-gallery display whose heavy weights turn wide and eccentric; avant-garde, artsy. Fashion, art, manifestos.',
    pairsWith: ['Inter', 'Instrument Serif'],
    file: 'Syne-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 800,
    scripts: ['latin', 'latin-ext', 'greek'],
  },
  {
    family: 'Exo 2',
    category: 'display',
    character:
      'Techno geometric sans with angled cuts; sci-fi, gaming, automotive. Esports, tech specs.',
    pairsWith: ['Orbitron', 'Roboto'],
    file: 'Exo2-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Barlow Condensed',
    category: 'display',
    character:
      'Condensed industrial grotesk; athletic, efficient, scoreboard. Sport, fitness stats, data tags. Common, so pick it on purpose.',
    pairsWith: ['Barlow', 'Big Shoulders'],
    file: 'BarlowCondensed-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 800,
    boldFile: 'BarlowCondensed-ExtraBold.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Luckiest Guy',
    category: 'display',
    character:
      'Chunky cartoon caps; goofy, loud, Saturday-morning. Kids, gaming, comedy and challenge vlogs.',
    pairsWith: ['Fredoka', 'Nunito'],
    file: 'LuckiestGuy-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Lilita One',
    category: 'display',
    character: 'Heavy rounded display; friendly, punchy, game-menu. Gaming, kids, food promos.',
    pairsWith: ['Nunito', 'Poppins'],
    file: 'LilitaOne-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Titan One',
    category: 'display',
    character: 'Fat rounded display; bubbly, sweet, inflatable. Candy, toys, celebrations.',
    pairsWith: ['Fredoka', 'Quicksand'],
    file: 'TitanOne-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Bungee',
    category: 'display',
    character:
      'Blocky caps from vertical urban signage; street, arcade, loud. Hip-hop, gaming, city signage looks.',
    pairsWith: ['Rubik', 'Space Mono'],
    file: 'Bungee-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Rubik Mono One',
    category: 'display',
    character: 'Heavy monospaced caps; blocky, graphic, retro-game poster. Bold labels, tech-pop.',
    pairsWith: ['Rubik', 'Space Mono'],
    file: 'RubikMonoOne-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'cyrillic', 'hebrew'],
  },
  {
    family: 'Righteous',
    category: 'display',
    character:
      'Rounded deco-retro display; smooth 60s-70s groove. Neon signs, music, diners, surf.',
    pairsWith: ['Lato', 'Pacifico'],
    file: 'Righteous-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Staatliches',
    category: 'display',
    character:
      'Condensed caps with Bauhaus-industrial geometry; punchy, stencil-like. Posters, streetwear, labels.',
    pairsWith: ['Montserrat', 'Space Mono'],
    file: 'Staatliches-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Teko',
    category: 'display',
    character:
      'Squarish condensed sans; techy, athletic, HUD-like. Sport and esports overlays, timers.',
    pairsWith: ['Exo 2', 'Barlow'],
    file: 'Teko-Variable.ttf',
    variable: true,
    minWeight: 300,
    maxWeight: 700,
    scripts: ['latin', 'devanagari'],
  },
  {
    family: 'Big Shoulders',
    category: 'display',
    character:
      'Narrow display from Chicago civic signage; industrial, bold, civic. City stories, sport, documentary titles.',
    pairsWith: ['Barlow Condensed', 'Libre Baskerville'],
    file: 'BigShoulders-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'League Gothic',
    category: 'display',
    character:
      'Tall narrow gothic revived from the early 1900s; vintage newspaper, Americana. Headlines, history, posters.',
    pairsWith: ['Libre Baskerville', 'Courier Prime'],
    file: 'LeagueGothic-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Alfa Slab One',
    category: 'display',
    character:
      'Heavy slab serif; sturdy, western, vintage poster. Heritage, food, Americana, est.-dates.',
    pairsWith: ['Lato', 'Josefin Sans'],
    file: 'AlfaSlabOne-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Russo One',
    category: 'display',
    character: 'Squarish heavy sans; motorsport and military-tech edge. Racing, gaming, hardware.',
    pairsWith: ['Exo 2', 'Roboto'],
    file: 'RussoOne-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Orbitron',
    category: 'display',
    character:
      'Geometric sci-fi display; futuristic, space-age, electronic. Sci-fi, synthwave, gaming HUDs.',
    pairsWith: ['Exo 2', 'Space Mono'],
    file: 'Orbitron-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 900,
    scripts: ['latin'],
  },
  {
    family: 'Passion One',
    category: 'display',
    character:
      'Heavy rounded condensed display; energetic, party, sporty-casual. Promos, social hooks.',
    pairsWith: ['Lato', 'Poppins'],
    file: 'PassionOne-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'PassionOne-Bold.ttf',
    scripts: ['latin'],
  },
  {
    family: 'Paytone One',
    category: 'display',
    character: 'Bold rounded display sans; weighty, friendly, upbeat. Social titles, food, kids.',
    pairsWith: ['Nunito', 'Lato'],
    file: 'PaytoneOne-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Chewy',
    category: 'display',
    character: 'Soft cartoon display; gummy, goofy, candy-like. Kids, snacks, comedy.',
    pairsWith: ['Fredoka', 'Patrick Hand'],
    file: 'Chewy-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Knewave',
    category: 'display',
    character:
      'Bold brush-painted italic; graffiti, surf and skate energy. Action sports, streetwear. Common, so pick it on purpose.',
    pairsWith: ['Montserrat', 'Oswald'],
    file: 'Knewave-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Shrikhand',
    category: 'display',
    character:
      'Heavy italic display with swelling, Gujarati-inspired curves; retro, sweet, flamboyant. 70s, food, festive.',
    pairsWith: ['Poppins', 'Lato'],
    file: 'Shrikhand-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Abril Fatface',
    category: 'display',
    character:
      'Fat-face Didone; high-contrast, dramatic, vintage magazine. Editorial titles, fashion, posters.',
    pairsWith: ['Lato', 'Montserrat'],
    file: 'AbrilFatface-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'DM Serif Display',
    category: 'serif',
    character:
      'High-contrast display serif; elegant, editorial, warm. Magazine titles, testimonials, lifestyle, food.',
    pairsWith: ['DM Sans', 'Inter'],
    file: 'DMSerifDisplay-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    italicFile: 'DMSerifDisplay-Italic.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Playfair Display',
    category: 'serif',
    character:
      'High-contrast transitional serif; refined, literary, luxurious. Luxury, editorial, weddings, quotes.',
    pairsWith: ['Montserrat', 'Lato'],
    file: 'PlayfairDisplay-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 900,
    italicFile: 'PlayfairDisplay-Italic-Variable.ttf',
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Merriweather',
    category: 'serif',
    character:
      'Sturdy screen serif with a large x-height; trustworthy, bookish, readable. Documentary, news, long quotes.',
    pairsWith: ['Open Sans', 'Montserrat'],
    file: 'Merriweather-Variable.ttf',
    variable: true,
    minWeight: 300,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Fraunces',
    category: 'serif',
    character:
      'Soft old-style display serif with wonky charm; warm, characterful, 70s-revival. Food, craft brands, chapter titles.',
    pairsWith: ['Inter', 'Space Mono'],
    file: 'Fraunces-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    italicFile: 'Fraunces-Italic-Variable.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Instrument Serif',
    category: 'serif',
    character:
      'Condensed modern display serif; sleek, fashionable, current-editorial. Documentary and fashion titles, art.',
    pairsWith: ['Inter', 'Geist'],
    file: 'InstrumentSerif-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    italicFile: 'InstrumentSerif-Italic.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Lora',
    category: 'serif',
    character:
      'Contemporary calligraphic serif; balanced, gentle, literary. Quotes, storytelling, credits.',
    pairsWith: ['Montserrat', 'Poppins'],
    file: 'Lora-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 700,
    italicFile: 'Lora-Italic-Variable.ttf',
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Libre Baskerville',
    category: 'serif',
    character:
      'Classic transitional book serif; scholarly, timeless, trustworthy. History, law, literary quotes.',
    pairsWith: ['Montserrat', 'League Spartan'],
    file: 'LibreBaskerville-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 700,
    italicFile: 'LibreBaskerville-Italic-Variable.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Bodoni Moda',
    category: 'serif',
    character: 'Didone with hairline contrast; haute couture, glamorous. Fashion, perfume, luxury.',
    pairsWith: ['Raleway', 'Urbanist'],
    file: 'BodoniModa-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 900,
    italicFile: 'BodoniModa-Italic-Variable.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Cinzel',
    category: 'serif',
    character:
      'Capitals after Roman inscriptions; monumental, classical, epic. Trailers, fantasy, history, ceremonies.',
    pairsWith: ['Raleway', 'Great Vibes'],
    file: 'Cinzel-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Prata',
    category: 'serif',
    character:
      'Delicate Didone-style display serif; graceful, jewellery-boutique. Beauty, weddings, luxury.',
    pairsWith: ['Raleway', 'Josefin Sans'],
    file: 'Prata-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'cyrillic'],
  },
  {
    family: 'Roboto Slab',
    category: 'serif',
    character: 'Mechanical slab serif; solid, sober, utilitarian. Tech explainers, news, labels.',
    pairsWith: ['Roboto', 'Barlow'],
    file: 'RobotoSlab-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 900,
    scripts: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  },
  {
    family: 'Young Serif',
    category: 'serif',
    character: 'Heavy old-style serif; warm, crafty, vintage cookbook. Food, craft, cosy titles.',
    pairsWith: ['Outfit', 'Inter'],
    file: 'YoungSerif-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Gloock',
    category: 'serif',
    character:
      'High-contrast display serif with sharp wedges; bold, dramatic, magazine-cover. Headlines, editorial, fashion.',
    pairsWith: ['Inter', 'Space Grotesk'],
    file: 'Gloock-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Space Mono',
    category: 'mono',
    character:
      'Geometric retro-futurist monospace; techy, editorial, 70s sci-fi. Kickers, timestamps, data, indie.',
    pairsWith: ['Space Grotesk', 'Fraunces'],
    file: 'SpaceMono-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'SpaceMono-Bold.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'JetBrains Mono',
    category: 'mono',
    character:
      'Coding monospace with a tall x-height; precise, developer. Code, specs, terminal looks.',
    pairsWith: ['Inter', 'Geist'],
    file: 'JetBrainsMono-Variable.ttf',
    variable: true,
    minWeight: 100,
    maxWeight: 800,
    scripts: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  },
  {
    family: 'IBM Plex Mono',
    category: 'mono',
    character:
      'Engineered corporate monospace with slab hints; rational, archival. Locations and timestamps, data, logs.',
    pairsWith: ['Inter', 'Merriweather'],
    file: 'IBMPlexMono-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'IBMPlexMono-Bold.ttf',
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Courier Prime',
    category: 'mono',
    character:
      'Refined Courier typewriter; screenplay, case file, nostalgic. Dates, journals, chapter cards.',
    pairsWith: ['Libre Baskerville', 'Oswald'],
    file: 'CourierPrime-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'CourierPrime-Bold.ttf',
    italicFile: 'CourierPrime-Italic.ttf',
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'VT323',
    category: 'mono',
    character:
      'Pixel font from a VT320 terminal; CRT, hacker, retro computing. Glitch, loading screens, 80s tech.',
    pairsWith: ['Press Start 2P', 'Space Mono'],
    file: 'VT323-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Press Start 2P',
    category: 'mono',
    character:
      '8-bit arcade bitmap; nostalgic, gamey, chunky. Retro games, level titles, scores. Keep it small.',
    pairsWith: ['VT323', 'Silkscreen'],
    file: 'PressStart2P-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  },
  {
    family: 'Silkscreen',
    category: 'mono',
    character: 'Tiny pixel capitals; lo-fi, early-web, 8-bit HUD. Retro labels, small tags.',
    pairsWith: ['Press Start 2P', 'Space Mono'],
    file: 'Silkscreen-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'Silkscreen-Bold.ttf',
    scripts: ['latin'],
  },
  {
    family: 'Caveat',
    category: 'handwritten',
    character:
      'Casual marker handwriting; personal, margin-note, friendly. Asides, annotations, vlog notes.',
    pairsWith: ['Montserrat', 'Inter'],
    file: 'Caveat-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 700,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Pacifico',
    category: 'handwritten',
    character: 'Retro surf brush script; summery, fun, 50s logo. Beach, food, casual brands.',
    pairsWith: ['Lato', 'Montserrat'],
    file: 'Pacifico-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Shadows Into Light',
    category: 'handwritten',
    character: 'Neat, thin handwriting; light, youthful, diary. Photo notes, crafts, scrapbook.',
    pairsWith: ['Lato', 'Nunito'],
    file: 'ShadowsIntoLight-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Permanent Marker',
    category: 'handwritten',
    character:
      'Bold marker scrawl; raw, energetic, DIY. Day counts, street, skate, sports doodles.',
    pairsWith: ['Oswald', 'Montserrat'],
    file: 'PermanentMarker-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Dancing Script',
    category: 'handwritten',
    character: 'Bouncy casual script; lively, romantic-casual. Invitations, food, lifestyle.',
    pairsWith: ['Montserrat', 'Josefin Sans'],
    file: 'DancingScript-Variable.ttf',
    variable: true,
    minWeight: 400,
    maxWeight: 700,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Satisfy',
    category: 'handwritten',
    character: 'Relaxed brush cursive; warm, retro shop-sign. Cafes, travel, lifestyle.',
    pairsWith: ['Lato', 'Raleway'],
    file: 'Satisfy-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Great Vibes',
    category: 'handwritten',
    character:
      'Formal flowing copperplate script; romantic, ornate. Weddings, luxury, sign-offs; a script accent over caps.',
    pairsWith: ['Cinzel', 'Anton'],
    file: 'GreatVibes-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Sacramento',
    category: 'handwritten',
    character: 'Thin monoline script; delicate, signature-like. Beauty, weddings, soft accents.',
    pairsWith: ['Raleway', 'Josefin Sans'],
    file: 'Sacramento-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Yellowtail',
    category: 'handwritten',
    character: '50s-60s brush script; vintage, Americana, team-jersey. Retro, diners, road trips.',
    pairsWith: ['Poppins', 'League Gothic'],
    file: 'Yellowtail-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Lobster',
    category: 'handwritten',
    character:
      'Bold connected retro script; kitschy, loud, very familiar. Diners, fun food; use with intent.',
    pairsWith: ['Lato', 'Open Sans'],
    file: 'Lobster-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext', 'cyrillic'],
  },
  {
    family: 'Patrick Hand',
    category: 'handwritten',
    character:
      'Neat printed handwriting; friendly, teacherly, clear. Notes, whiteboard explainers, kids.',
    pairsWith: ['Nunito', 'Fredoka'],
    file: 'PatrickHand-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Rock Salt',
    category: 'handwritten',
    character: 'Rough marker handwriting; gritty, adventurous, road-trip. Travel, rock, outdoors.',
    pairsWith: ['Oswald', 'Barlow Condensed'],
    file: 'RockSalt-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Gloria Hallelujah',
    category: 'handwritten',
    character: 'Comic-style teen handwriting; playful, doodly. School, kids, comedy notes.',
    pairsWith: ['Fredoka', 'Nunito'],
    file: 'GloriaHallelujah-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Homemade Apple',
    category: 'handwritten',
    character:
      'Realistic pen cursive; intimate, letter-writing. Signatures, family memories, personal quotes.',
    pairsWith: ['Lora', 'Libre Baskerville'],
    file: 'HomemadeApple-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Kaushan Script',
    category: 'handwritten',
    character:
      'Brush script with strong strokes; dynamic, sporty-casual. Fitness, food, energetic accents.',
    pairsWith: ['Montserrat', 'Oswald'],
    file: 'KaushanScript-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Mr Dafoe',
    category: 'handwritten',
    character:
      'Fast brush signature; stylish, autograph-like. Signatures, fashion and sport accents.',
    pairsWith: ['Bebas Neue', 'Montserrat'],
    file: 'MrDafoe-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin'],
  },
  {
    family: 'Caveat Brush',
    category: 'handwritten',
    character:
      'Brushier, bolder Caveat; expressive, sunny, casual. Playful titles, weekend and lifestyle lines.',
    pairsWith: ['Poppins', 'Montserrat'],
    file: 'CaveatBrush-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 400,
    scripts: ['latin', 'latin-ext'],
  },
  {
    family: 'Amatic SC',
    category: 'handwritten',
    character: 'Narrow hand-drawn small caps; rustic, crafty, farmers-market. Food, DIY, cosy.',
    pairsWith: ['Josefin Sans', 'Lato'],
    file: 'AmaticSC-Regular.ttf',
    variable: false,
    minWeight: 400,
    maxWeight: 700,
    boldFile: 'AmaticSC-Bold.ttf',
    scripts: ['latin', 'latin-ext', 'cyrillic', 'hebrew'],
  },
] as const;

export const DEFAULT_CAPTION_FONT_FAMILY = 'Inter';

export function getCaptionFont(family: string): CaptionFontFamily | undefined {
  return CAPTION_FONT_CATALOG.find((font) => font.family === family);
}

/**
 * The script of one character, in the catalog's vocabulary, or `undefined` for anything the
 * catalog does not track (digits, punctuation, emoji, scripts no bundled face is measured
 * for). Only letters and combining marks count: the danda and the Arabic comma are shared
 * punctuation, and a combining accent belongs to whatever letter it sits on.
 */
function scriptOfChar(char: string): CaptionFontScript | undefined {
  if (!/[\p{L}\p{M}]/u.test(char)) return undefined;
  if (/\p{Script=Latin}/u.test(char)) {
    // `codePointAt` is defined: `char` is one code point from a for-of over a string.
    return char.codePointAt(0)! <= 0xff ? 'latin' : 'latin-ext';
  }
  if (/\p{Script=Cyrillic}/u.test(char)) return 'cyrillic';
  if (/\p{Script=Greek}/u.test(char)) return 'greek';
  if (/\p{Script=Devanagari}/u.test(char)) return 'devanagari';
  if (/\p{Script=Bengali}/u.test(char)) return 'bengali';
  if (/\p{Script=Arabic}/u.test(char)) return 'arabic';
  if (/\p{Script=Hebrew}/u.test(char)) return 'hebrew';
  if (/\p{Script=Thai}/u.test(char)) return 'thai';
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(char)) return 'cjk';
  return undefined;
}

/**
 * The catalog scripts `text` is written in, in {@link CAPTION_FONT_SCRIPTS} order.
 *
 * @param text - Any caption or title text.
 */
export function captionScriptsIn(text: string): readonly CaptionFontScript[] {
  const found = new Set<CaptionFontScript>();
  for (const char of text.normalize('NFC')) {
    const script = scriptOfChar(char);
    if (script !== undefined) found.add(script);
  }
  return CAPTION_FONT_SCRIPTS.filter((script) => found.has(script));
}

/** The bundled families that can draw `script`, in catalog order. */
export function captionFontsWithScript(script: CaptionFontScript): readonly string[] {
  return CAPTION_FONT_CATALOG.filter((font) => font.scripts.includes(script)).map(
    (font) => font.family,
  );
}
