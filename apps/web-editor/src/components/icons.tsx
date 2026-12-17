/**
 * The editor's icon set (PROMPT §4 — replace emoji with a real, minimal icon set).
 *
 * One module re-exports every icon the UI uses from `lucide-react` (MIT/ISC,
 * tree-shakeable, monoline). Importing from here — never reaching into
 * `lucide-react` ad hoc — keeps the icon language consistent (no mixed
 * outline/filled styles) and gives a single place to swap the set later.
 *
 * Icons inherit `currentColor` and are sized on a 16/18/20 grid via {@link ICON_SIZE}.
 * Icon-only controls must still carry an `aria-label`/`title` at the call site.
 */
export {
  Link2,
  Film,
  Lightbulb,
  Monitor,
  Clapperboard,
  Home,
  AudioLines,
  Music,
  Image,
  Check,
  AlertTriangle,
  Minus,
  Pencil,
  Folder,
  Sparkles,
  Type,
  Captions,
  Wand2,
  // Element animation (In, Out, Loop): motion, not the AI rail's wand.
  Orbit,
  SlidersHorizontal,
  // Settings → Privacy: the local diagnostics log.
  ShieldCheck,
  FileText,
  SkipBack,
  SkipForward,
  Play,
  Pause,
  ChevronLeft,
  ChevronRight,
  // Prev/next EDIT POINT. Deliberately distinct from ChevronLeft/Right (prev/next
  // FRAME) and from SkipBack/Forward (jump to start/end) — three adjacent pairs of
  // transport buttons that must not read as the same gesture at a glance.
  ChevronFirst,
  ChevronLast,
  Frame,
  Repeat,
  Copy,
  Scissors,
  Combine,
  Trash2,
  ListX,
  MessageCircleQuestion,
  Flag,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Minimize2,
  Undo2,
  Redo2,
  Download,
  HardDrive,
  Receipt,
  X,
  Search,
  Volume2,
  VolumeX,
  Lock,
  LockOpen,
  Keyboard,
  Settings,
  Plus,
  FolderOpen,
  FolderPlus,
  Upload,
  Save,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Contrast,
  Eye,
  EyeOff,
  Star,
  Square,
  ImagePlus,
  MessageSquare,
  ArrowLeftRight,
  Scan,
  Pipette,
  Palette,
  MoreHorizontal,
  Headphones,
  GripHorizontal,
  Map,
  Send,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  History,
  Key,
  Grid3x3 as Grid,
  Info,
  HelpCircle,
  Zap,
  Hand,
  MousePointer2,
  Magnet,
  Ban,
  Wifi,
  WifiOff,
  Gauge,
  Crop,
  Layers,
  BookOpen,
  Wrench,
  CloudUpload,
  Bookmark,
  // The keyframe marker, in the inspector and (Phase 6) on the timeline. Outline at
  // rest, filled via CSS when a keyframe sits at the playhead, so the two states read
  // apart by shape weight and not by colour alone.
  Diamond,
  Paperclip,
  // Mask tools (MK4): shape tools on the monitor and the mask list's drag grip.
  Circle,
  PenTool,
  GripVertical,
  // Analytic mask tools (MK8.1): split, mirror band, gradient.
  SquareSplitHorizontal,
  FlipVertical2,
  Blend,
  // Shape presets (MK8.3).
  Shapes,
  // The Jobs rail tab (BR6.12).
  ListChecks,
  // The Inspector's Sticker section (plan/elements EL6a).
  Smile,
  // Elements → Photos and Videos (plan/elements EL9): Add as overlay, and the orientation filter.
  PictureInPicture2,
  RectangleHorizontal,
  RectangleVertical,
} from 'lucide-react';
export type { LucideIcon } from 'lucide-react';

/** Consistent icon sizes (px) on a 16/18/20 grid. */
export const ICON_SIZE = {
  /** Dense controls: tabs, list rows. */
  sm: 16,
  /** Default: toolbar and transport buttons. */
  md: 18,
  /** Emphasis: primary transport. */
  lg: 20,
} as const;
