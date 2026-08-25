// components/index.ts — the primitive barrel. Every screen imports its primitives from
// "@/components" (or a relative path to here) rather than reaching into individual files.
// Re-exports each component AND its prop types (verbatimModuleSyntax: types via `export type`).

// ── Icon set ──────────────────────────────────────────────────────────────
export { Icon } from "./Icon";
export type { IconName } from "./Icon";

export { CategoryIcon, categoryGlyph } from "./CategoryIcon";
export type { CategoryIconProps } from "./CategoryIcon";

// ── Brand ─────────────────────────────────────────────────────────────────
export { BrandMark, BrandLockup } from "./BrandMark";
export type { BrandMarkProps, BrandLockupProps, BrandTone } from "./BrandMark";

// ── Leaf primitives ─────────────────────────────────────────────────────────
export { Money } from "./Money";
export type { MoneyProps, MoneyKind } from "./Money";

export { Button } from "./Button";
export type { ButtonProps, ButtonVariant, ButtonSize } from "./Button";

export { Card } from "./Card";
export type { CardProps } from "./Card";

export { Field, Input, RevealButton, Select } from "./Field";
export type { FieldProps, InputProps, RevealButtonProps, SelectProps } from "./Field";

export { Chip } from "./Chip";
export type { ChipProps } from "./Chip";

export { Avatar } from "./Avatar";
export type { AvatarProps, AvatarSize } from "./Avatar";

export { AvatarPhotoProvider, useAvatarPhoto, useAvatarPhotoMap } from "./AvatarPhotos";
export type { AvatarPhotoMap, AvatarPhotoProviderProps } from "./AvatarPhotos";

export { AvatarPair, settlesForLabel, headCount } from "./AvatarPair";
export type { AvatarPairProps, PairMember } from "./AvatarPair";

export { Status } from "./Status";
export type { StatusProps, StatusKind } from "./Status";

export { Tag } from "./Tag";
export type { TagProps } from "./Tag";

export { Segmented } from "./Segmented";
export type { SegmentedProps, SegmentedOption } from "./Segmented";

export { ThemeChoice } from "./ThemeChoice";
export type { ThemeChoiceProps } from "./ThemeChoice";

export { Reconcile } from "./Reconcile";
export type { ReconcileProps } from "./Reconcile";

// ── Composite primitives ─────────────────────────────────────────────────────
export { DebtEdge } from "./DebtEdge";
export type { DebtEdgeProps } from "./DebtEdge";

export { Row, Edge } from "./Row";
export type { RowProps, EdgeProps } from "./Row";

export { Sheet } from "./Sheet";
export type { SheetProps } from "./Sheet";

export { Toast, TOAST_DURATION_MS } from "./Toast";
export type { ToastProps, ToastKind } from "./Toast";

export { Skeleton } from "./Skeleton";
export type { SkeletonProps, SkeletonVariant } from "./Skeleton";

export {
  EmptyState,
  EmptyArt,
  EMPTY_NO_TRIPS,
  EMPTY_NO_EXPENSES,
  EMPTY_NO_BALANCES,
  EMPTY_NO_HISTORY,
  EMPTY_NO_REPORTS,
} from "./EmptyState";
export type { EmptyStateProps } from "./EmptyState";

export { Banner } from "./Banner";
export type { BannerProps, BannerKind } from "./Banner";

export { ErrorState, ERROR_RETRY, ERROR_FORBIDDEN } from "./ErrorState";
export type { ErrorStateProps, ErrorStateVariant } from "./ErrorState";

export { SessionExpiredCard } from "./SessionExpiredCard";
export type { SessionExpiredCardProps } from "./SessionExpiredCard";

// ── App shell (responsive chrome) ────────────────────────────────────────────
export { AppShell } from "./AppShell";
export type { AppShellProps, AppShellVariant, NavItem } from "./AppShell";
