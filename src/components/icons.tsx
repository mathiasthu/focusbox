import {
  ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, Calendar, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Coffee, Crosshair,
  ExternalLink, List, ListChecks, ListOrdered, MessageSquare, NotebookText, PanelLeftOpen, Pause, Pencil, Play, Plus,
  Search, SendHorizontal, Settings, Shield, Trash, Undo2, Users, X,
  Moon, Leaf, Footprints, BookOpen, Circle, CircleCheck, Ellipsis, Flag, Paperclip, ChevronUp, Utensils, Headphones, CalendarDays,
  type LucideIcon, type LucideProps,
} from "lucide-react";

/** One line weight and a default size for every icon in the app. Decorative unless a label is passed. */
function icon(Glyph: LucideIcon) {
  return function AppIcon({ size = 16, strokeWidth = 1.75, ...rest }: LucideProps) {
    const labelled = rest["aria-label"] !== undefined;
    return <Glyph size={size} strokeWidth={strokeWidth} aria-hidden={labelled ? undefined : true} {...rest} />;
  };
}

export const ArrowLeftIcon = icon(ArrowLeft);
export const ArrowLeftRightIcon = icon(ArrowLeftRight);
export const ArrowRightIcon = icon(ArrowRight);
export const ArrowUpIcon = icon(ArrowUp);
export const SearchIcon = icon(Search);
export const UndoIcon = icon(Undo2);
export const CheckIcon = icon(Check);
export const CoffeeIcon = icon(Coffee);
export const NotebookIcon = icon(NotebookText);
export const PanelLeftOpenIcon = icon(PanelLeftOpen);
export const PauseIcon = icon(Pause);
export const PencilIcon = icon(Pencil);
export const PlayIcon = icon(Play);
export const CalendarIcon = icon(Calendar);
export const ChevronDownIcon = icon(ChevronDown);
export const ChevronLeftIcon = icon(ChevronLeft);
export const ChevronRightIcon = icon(ChevronRight);
export const ClockIcon = icon(Clock);
export const CrosshairIcon = icon(Crosshair);
export const ExternalLinkIcon = icon(ExternalLink);
export const ListIcon = icon(List);
export const ListChecksIcon = icon(ListChecks);
export const ListOrderedIcon = icon(ListOrdered);
export const MessageSquareIcon = icon(MessageSquare);
export const PlusIcon = icon(Plus);
export const SendHorizontalIcon = icon(SendHorizontal);
export const SettingsIcon = icon(Settings);
export const ShieldIcon = icon(Shield);
export const TrashIcon = icon(Trash);
export const UsersIcon = icon(Users);
export const XIcon = icon(X);
export const MoonIcon = icon(Moon);
export const LeafIcon = icon(Leaf);
export const FootprintsIcon = icon(Footprints);
export const BookOpenIcon = icon(BookOpen);
export const CircleIcon = icon(Circle);
export const CircleCheckIcon = icon(CircleCheck);
export const EllipsisIcon = icon(Ellipsis);
export const FlagIcon = icon(Flag);
export const PaperclipIcon = icon(Paperclip);
export const ChevronUpIcon = icon(ChevronUp);
export const UtensilsIcon = icon(Utensils);
export const HeadphonesIcon = icon(Headphones);
export const CalendarDaysIcon = icon(CalendarDays);
