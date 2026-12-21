import {
  ArrowRight, Calendar, ChevronDown, ChevronLeft, ChevronRight, Clock, Crosshair, ExternalLink,
  List, ListChecks, ListOrdered, MessageSquare, Plus, SendHorizontal, Settings, Shield, Trash, Users, X,
  type LucideIcon, type LucideProps,
} from "lucide-react";

/** One line weight and a default size for every icon in the app. Decorative unless a label is passed. */
function icon(Glyph: LucideIcon) {
  return function AppIcon({ size = 16, strokeWidth = 1.75, ...rest }: LucideProps) {
    const labelled = rest["aria-label"] !== undefined;
    return <Glyph size={size} strokeWidth={strokeWidth} aria-hidden={labelled ? undefined : true} {...rest} />;
  };
}

export const ArrowRightIcon = icon(ArrowRight);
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
