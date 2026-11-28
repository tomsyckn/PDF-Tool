// Only the icons we use are imported, so the bundle stays small.
import {
  createElement,
  FolderOpen, Save, FileDown, Printer, Share2, Search, LayoutGrid, SunMoon, CircleHelp,
  PanelLeft, ChevronUp, ChevronDown, ZoomOut, ZoomIn, RotateCcw, RotateCw, MousePointer2,
  Hand, Highlighter, PenLine, Type, Shapes, Eraser, Signature, CalendarClock, ImagePlus,
  Undo2, Redo2, FilePlus2, FilePlus, FileOutput, Trash2, X, FileUp, Files, Images, Mail,
  FolderSearch, Download, Square, Circle, Minus, MoveUpRight, ShieldCheck, Check,
  CircleAlert, Info, Copy, Scissors, Keyboard, KeyRound, Upload, Pencil, Lock, FileText,
  Clock, Plus, Send, Users,
} from 'lucide';

const ICONS = {
  FolderOpen, Save, FileDown, Printer, Share2, Search, LayoutGrid, SunMoon, CircleHelp,
  PanelLeft, ChevronUp, ChevronDown, ZoomOut, ZoomIn, RotateCcw, RotateCw, MousePointer2,
  Hand, Highlighter, PenLine, Type, Shapes, Eraser, Signature, CalendarClock, ImagePlus,
  Undo2, Redo2, FilePlus2, FilePlus, FileOutput, Trash2, X, FileUp, Files, Images, Mail,
  FolderSearch, Download, Square, Circle, Minus, MoveUpRight, ShieldCheck, Check,
  CircleAlert, Info, Copy, Scissors, Keyboard, KeyRound, Upload, Pencil, Lock, FileText,
  Clock, Plus, Send, Users,
};

export function icon(name) {
  const node = ICONS[name];
  if (!node) {
    console.warn('Missing icon', name);
    return document.createElement('span');
  }
  const el = createElement(node);
  el.classList.add('lucide');
  el.setAttribute('aria-hidden', 'true');
  return el;
}

/** Replace every <i data-icon="Name"> inside root with the SVG icon. */
export function hydrateIcons(root = document) {
  root.querySelectorAll('i[data-icon]').forEach((i) => i.replaceWith(icon(i.dataset.icon)));
}
