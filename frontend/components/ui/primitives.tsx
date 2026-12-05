"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) { return <div className={cn("rounded-xl border border-zinc-800 bg-zinc-900 shadow-[0_8px_28px_rgba(0,0,0,.14)]", className)} {...props} />; }
export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) { return <div className={cn("flex flex-col gap-1 p-5", className)} {...props} />; }
export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) { return <div className={cn("p-5 pt-0", className)} {...props} />; }
export function Badge({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) { return <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium", className)} {...props} />; }
export function Button({ className, variant = "default", asChild = false, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "default" | "outline" | "ghost"; asChild?: boolean }) {
  const styles = { default: "bg-indigo-500 text-white hover:bg-indigo-400", outline: "border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800", ghost: "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" };
  const classes = cn("inline-flex h-9 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50", styles[variant], className);
  if (asChild) {
    const child = React.Children.only(props.children) as React.ReactElement<{ className?: string }>;
    return React.cloneElement(child, { className: cn(classes, child.props.className) });
  }
  return <button className={classes} {...props} />;
}
export const ScrollArea = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(function ScrollArea({ className, children, ...props }, ref) { return <div ref={ref} className={cn("overflow-y-auto overscroll-contain", className)} {...props}>{children}</div>; });
export function Tabs({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) { return <div className={className} {...props} />; }
export function TabsList({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) { return <div role="tablist" className={cn("inline-flex items-center rounded-lg bg-zinc-950 p-1", className)} {...props} />; }
export function TabsTrigger({ className, active, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) { return <button role="tab" aria-selected={active} className={cn("rounded-md px-3 py-1.5 text-xs font-medium transition-colors", active ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300", className)} {...props} />; }
export function Select({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) { return <select className={cn("h-9 appearance-none rounded-lg border border-zinc-800 bg-zinc-900 px-3 pr-8 text-sm text-zinc-300 outline-none transition focus:border-indigo-500", className)} {...props} />; }
export function Dialog({ open, onOpenChange, children }: { open: boolean; onOpenChange: (open: boolean) => void; children: React.ReactNode }) {
  React.useEffect(() => { if (!open) return; const close = (event: KeyboardEvent) => { if (event.key === "Escape") onOpenChange(false); }; window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close); }, [open, onOpenChange]);
  if (!open) return null;
  return <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget) onOpenChange(false); }}>{children}</div>;
}
export function DialogContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) { return <div role="dialog" aria-modal="true" className={cn("h-full w-full max-w-xl overflow-y-auto border-l border-zinc-800 bg-zinc-950 p-6 shadow-2xl", className)} {...props} />; }
export function DialogTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) { return <h2 className={cn("text-lg font-semibold text-zinc-100", className)} {...props} />; }
