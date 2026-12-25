import React from 'react';
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  AudioLines,
  BookOpen,
  Box,
  Brain,
  CalendarClock,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clapperboard,
  ClipboardCheck,
  CodeXml,
  Columns3,
  Copy,
  CornerUpLeft,
  Cpu,
  Crosshair,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  Film,
  Folder,
  FolderOpen,
  Heart,
  History,
  Image as LucideImage,
  Inbox,
  Info,
  KeyRound,
  Keyboard,
  Layers,
  LayoutGrid,
  Link,
  ListChecks,
  LoaderCircle,
  Lock,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  Minimize2,
  Moon,
  MoreHorizontal,
  Move,
  Palette,
  PanelLeft,
  PanelLeftClose,
  Paperclip,
  Pause,
  Play,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Scale,
  Search,
  Send,
  Settings,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePen,
  Star,
  Sun,
  Terminal,
  TextCursorInput,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  Type,
  Unlock,
  Upload,
  UserRound,
  Users,
  Video as LucideVideo,
  Wifi,
  Workflow,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { BrandIconAgent, BrandIconExpert, BrandIconInfinite } from './icons-extra.jsx';

const SW = 1.6;

/**
 * 统一图标入口：全仓使用 Lucide 线型图标与造物品牌自定义图标，线宽统一为 1.6px。
 * 同时保留全部旧导出别名以维持既有界面零回归。
 */
const LUCIDE_MAP = {
  'panel-left': PanelLeft,
  'panel-left-close': PanelLeftClose,
  'square-pen': SquarePen,
  search: Search,
  inbox: Inbox,
  info: Info,
  folder: Folder,
  'folder-open': FolderOpen,
  workflow: Workflow,
  settings: Settings,
  history: History,
  film: Film,
  'message-square': MessageSquare,
  'message-square-plus': MessageSquarePlus,
  'chevron-right': ChevronRight,
  'chevron-left': ChevronLeft,
  'chevron-down': ChevronDown,
  'chevron-up': ChevronUp,
  'arrow-down': ArrowDown,
  'arrow-up': ArrowUp,
  'arrow-right': ArrowRight,
  'arrow-left-right': ArrowLeftRight,
  'circle-dashed': CircleDashed,
  'circle-check': CircleCheck,
  'circle-x': CircleX,
  'loader-circle': LoaderCircle,
  'shield-check': ShieldCheck,
  'shield-alert': ShieldAlert,
  'triangle-alert': TriangleAlert,
  'corner-up-left': CornerUpLeft,
  'rotate-ccw': RotateCcw,
  'rotate-cw': RotateCw,
  'book-open': BookOpen,
  'list-checks': ListChecks,
  'clipboard-check': ClipboardCheck,
  'calendar-clock': CalendarClock,
  'layout-grid': LayoutGrid,
  'sliders-horizontal': SlidersHorizontal,
  'columns-3': Columns3,
  'user-round': UserRound,
  'audio-lines': AudioLines,
  'code-xml': CodeXml,
  'external-link': ExternalLink,
  'file-text': FileText,
  'file-up': FileUp,
  'share-2': Share2,
  'refresh-cw': RefreshCw,
  'zoom-in': ZoomIn,
  'zoom-out': ZoomOut,
  'more-horizontal': MoreHorizontal,
  brain: Brain,
  cpu: Cpu,
  layers: Layers,
  palette: Palette,
  keyboard: Keyboard,
  puzzle: Puzzle,
  plug: Plug,
  terminal: Terminal,
  wifi: Wifi,
  wrench: Wrench,
  users: Users,
  heart: Heart,
  star: Star,
  lock: Lock,
  unlock: Unlock,
  maximize: Maximize2,
  minimize: Minimize2,
  crosshair: Crosshair,
  eye: Eye,
  'eye-off': EyeOff,
  type: Type,
  paperclip: Paperclip,
  link: Link,
  save: Save,
  play: Play,
  pause: Pause,
  square: Square,
  plus: Plus,
  copy: Copy,
  trash: Trash2,
  'trash-2': Trash2,
  upload: Upload,
  download: Download,
  check: Check,
  x: X,
  image: LucideImage,
  video: LucideVideo,
  mic: Mic,
  box: Box,
  clapperboard: Clapperboard,
  camera: Camera,
  move: Move,
  scale: Scale,
  key: KeyRound,
  ticket: KeyRound,
  'thumbs-up': ThumbsUp,
  moon: Moon,
  sun: Sun,
  sparkles: Sparkles,
};

export function ZwIcon({ name, size = 15, className = '' }) {
  if (name === 'zw-agent') return <BrandIconAgent size={size} strokeWidth={SW} className={className} />;
  if (name === 'zw-expert') return <BrandIconExpert size={size} strokeWidth={SW} className={className} />;
  if (name === 'zw-infinite') return <BrandIconInfinite size={size} strokeWidth={SW} className={className} />;
  const Comp = LUCIDE_MAP[name] || FileText;
  return <Comp size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}

export function IconSpark({ size = 15, className = '' }) {
  return <BrandIconAgent size={size} strokeWidth={SW} className={className} />;
}
export function IconInput({ size = 14, className = '' }) {
  return <TextCursorInput size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconDatabase({ size = 14, className = '' }) {
  return <BookOpen size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconBrain({ size = 14, className = '' }) {
  return <Brain size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconImage({ size = 14, className = '' }) {
  return <LucideImage size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconVideo({ size = 14, className = '' }) {
  return <LucideVideo size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconAudio({ size = 14, className = '' }) {
  return <Mic size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconFilm({ size = 14, className = '' }) {
  return <Clapperboard size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconCheck({ size = 14, className = '' }) {
  return <CircleCheck size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconPlainCheck({ size = 13, className = '' }) {
  return <Check size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconSliders({ size = 15, className = '' }) {
  return <SlidersHorizontal size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconPlus({ size = 15, className = '' }) {
  return <Plus size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconCopy({ size = 14, className = '' }) {
  return <Copy size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconFolder({ size = 14, className = '' }) {
  return <Folder size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconFileText({ size = 14, className = '' }) {
  return <FileText size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconImport({ size = 14, className = '' }) {
  return <Download size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconExport({ size = 14, className = '' }) {
  return <Upload size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconKey({ size = 14, className = '' }) {
  return <KeyRound size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconClose({ size = 14, className = '' }) {
  return <X size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconTrash({ size = 14, className = '' }) {
  return <Trash2 size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconExternal({ size = 14, className = '' }) {
  return <ExternalLink size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconPlay({ size = 14, className = '' }) {
  return <Play size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconStop({ size = 14, className = '' }) {
  return <Square size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconSend({ size = 14, className = '' }) {
  return <Send size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconMessage({ size = 14, className = '' }) {
  return <MessageSquare size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconRefresh({ size = 14, className = '' }) {
  return <RefreshCw size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconBlocks({ size = 14, className = '' }) {
  return <LayoutGrid size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconTeam({ size = 14, className = '' }) {
  return <Users size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconCube({ size = 14, className = '' }) {
  return <Box size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconBoard({ size = 14, className = '' }) {
  return <BrandIconInfinite size={size} strokeWidth={SW} className={className} />;
}
export function IconWorkflow({ size = 14, className = '' }) {
  return <BrandIconExpert size={size} strokeWidth={SW} className={className} />;
}
export function IconReview({ size = 14, className = '' }) {
  return <ClipboardCheck size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconDataDb({ size = 14, className = '' }) {
  return <Database size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconClip({ size = 14, className = '' }) {
  return <Film size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconThumbsUp({ size = 14, className = '' }) {
  return <ThumbsUp size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export function IconHeart({ size = 14, className = '' }) {
  return <Heart size={size} strokeWidth={SW} className={className} aria-hidden="true" />;
}
export { BrandIconAgent, BrandIconExpert, BrandIconInfinite };
