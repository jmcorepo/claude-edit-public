import type { ComponentProps, ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ml-1.5 rounded-sm border border-faint bg-background px-1 py-px font-mono text-[10.5px] text-muted-foreground">{children}</kbd>
}

/** An icon button with a tooltip. `label` is its accessible name; `shortcut` shows in the tooltip. */
export function IconButton({ label, shortcut, children, className, ...props }: ComponentProps<typeof Button> & { label: string; shortcut?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon" variant="ghost" aria-label={label} className={cn("text-muted-foreground hover:text-foreground", className)} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut ? <Kbd>{shortcut}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  )
}

/** A panel heading row. */
export function PanelHead({ title, children, id }: { title: ReactNode; children?: ReactNode; id?: string }) {
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
      <h2 id={id} className="text-[13px] font-medium text-foreground">
        {title}
      </h2>
      {children}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-60 flex-col items-center justify-center gap-2 p-8 text-center" data-testid="empty-state">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <p className="max-w-md text-muted-foreground">{children}</p>
    </div>
  )
}

export function StatusDot({ status }: { status: "pending" | "approved" | "changed" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        status === "approved" && "bg-ok",
        status === "changed" && "bg-warn",
        status === "pending" && "border border-subtle",
      )}
    />
  )
}

export function Count({ n, label }: { n: number; label: string }) {
  if (!n) return null
  return (
    <span className="tabular min-w-4 rounded-full bg-note px-1.5 text-center text-[10.5px] leading-4 font-semibold text-white" aria-label={label} title={label}>
      {n}
    </span>
  )
}
