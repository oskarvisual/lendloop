import type { ReactNode } from "react";

/**
 * Small, dependency-free UI primitives shared across the app.
 */

export function Button({
  children,
  variant = "primary",
  size = "md",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md";
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const variants = {
    primary:
      "bg-brand text-white hover:bg-brand-dark disabled:bg-brand/50 disabled:text-white",
    secondary:
      "bg-surface text-foreground border border-border hover:bg-background disabled:opacity-50",
    danger:
      "bg-red-600 text-white hover:bg-red-700 disabled:bg-red-600/50 disabled:text-white",
    ghost: "text-foreground hover:bg-background disabled:opacity-50",
  } as const;

  const sizes = {
    sm: "px-3 py-1.5 text-sm",
    md: "px-4 py-2 text-sm",
  } as const;

  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed ${variants[variant]} ${sizes[size]} ${className}`}
    >
      {children}
    </button>
  );
}

export function Card({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-xl border border-border bg-surface p-5 shadow-sm ${className}`}
    >
      {children}
    </div>
  );
}

const badgeStyles = {
  available: "bg-emerald-100 text-emerald-800",
  lent: "bg-amber-100 text-amber-800",
  reserved: "bg-sky-100 text-sky-800",
  unavailable: "bg-gray-200 text-gray-700",
  pending: "bg-amber-100 text-amber-800",
  approved: "bg-emerald-100 text-emerald-800",
  declined: "bg-red-100 text-red-700",
  cancelled: "bg-gray-200 text-gray-600",
  returned: "bg-sky-100 text-sky-800",
  active: "bg-emerald-100 text-emerald-800",
  overdue: "bg-red-100 text-red-700",
  success: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-700",
  neutral: "bg-gray-100 text-gray-700",
} as const;

export type BadgeTone = keyof typeof badgeStyles;

export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: BadgeTone;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${badgeStyles[tone]}`}
    >
      {children}
    </span>
  );
}

/**
 * Maps a domain status string onto a badge tone, with a safe fallback.
 */
export function statusTone(status: string): BadgeTone {
  if (status in badgeStyles) return status as BadgeTone;
  return "neutral";
}

export function Alert({
  kind = "info",
  children,
}: {
  kind?: "info" | "success" | "error";
  children: ReactNode;
}) {
  const kinds = {
    info: "border-sky-200 bg-sky-50 text-sky-900",
    success: "border-emerald-200 bg-emerald-50 text-emerald-900",
    error: "border-red-200 bg-red-50 text-red-900",
  } as const;

  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className={`rounded-lg border px-4 py-3 text-sm ${kinds[kind]}`}
    >
      {children}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-border bg-surface px-6 py-12 text-center">
      <p className="text-base font-medium text-foreground">{title}</p>
      {description ? (
        <p className="mx-auto mt-1 max-w-md text-sm text-muted">{description}</p>
      ) : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-lg bg-gray-200 ${className}`}
      aria-hidden="true"
    />
  );
}

export function PageHeading({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {title}
        </h1>
        {description ? (
          <p className="mt-1 max-w-2xl text-sm text-muted">{description}</p>
        ) : null}
      </div>
      {action}
    </div>
  );
}
