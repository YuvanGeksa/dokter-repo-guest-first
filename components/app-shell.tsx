"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, MotionConfig } from "framer-motion";
import { Activity, Bot, GitBranch, LayoutDashboard, Settings2, Sparkles } from "lucide-react";

const links = [
  { href: "/dashboard", label: "Home", icon: LayoutDashboard },
  { href: "/repositories", label: "Repos", icon: GitBranch },
  { href: "/agent", label: "Agent", icon: Bot },
  { href: "/activity", label: "Activity", icon: Activity },
  { href: "/settings", label: "Settings", icon: Settings2 },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const title = links.find((item) => item.href === pathname)?.label ?? "Workspace";

  if (pathname === "/setup" || pathname === "/login") return <>{children}</>;

  return (
    <div className="app-frame mx-auto flex min-h-screen max-w-[1600px] gap-4 p-3 sm:gap-5 sm:p-5">
      <aside className="desktop-sidebar glass hidden h-[calc(100dvh-2.5rem)] w-[248px] shrink-0 flex-col rounded-[30px] p-3 lg:sticky lg:top-5 lg:flex">
        <Link href="/dashboard" className="flex items-center gap-3 rounded-2xl px-2 py-3">
          <div className="brand-mark"><Sparkles size={18} /></div>
          <div className="min-w-0">
            <p className="text-sm font-semibold tracking-tight">Dokter Repo</p>
            <p className="mt-0.5 text-[9px] tracking-[.16em] muted">AI REPOSITORY ENGINEER</p>
          </div>
        </Link>

        <div className="workspace-card mt-6 rounded-2xl p-3">
          <div className="flex items-center justify-between">
            <p className="text-[9px] font-semibold tracking-[.16em] muted">YOUR WORKSPACE</p>
            <span className="guest-dot" />
          </div>
          <p className="mt-2 text-xs font-medium">Guest workspace</p>
          <p className="mt-1 text-[10px] leading-4 muted">No email or password needed.</p>
        </div>

        <p className="mb-2 mt-7 px-3 text-[9px] font-semibold tracking-[.2em] muted">WORKSPACE</p>
        <MotionConfig reducedMotion="user">
          <nav aria-label="Main navigation" className="space-y-1">
            {links.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link key={item.href} href={item.href} className={`nav-link relative flex items-center gap-3 rounded-xl px-3 py-3 text-xs transition ${active ? "text-white" : "text-white/48 hover:bg-white/[.045] hover:text-white"}`} aria-current={active ? "page" : undefined}>
                  {active && <motion.span layoutId="active-nav" className="absolute inset-0 -z-10 rounded-xl border border-white/10 bg-white/[.075]" transition={{ type: "spring", stiffness: 380, damping: 32 }} />}
                  <item.icon size={16} strokeWidth={1.8} />
                  {item.label === "Home" ? "Overview" : item.label}
                  {item.label === "Agent" && <span className="ml-auto rounded-md border border-indigo-200/15 bg-indigo-200/[.07] px-1.5 py-0.5 text-[9px] text-indigo-100">AI</span>}
                </Link>
              );
            })}
          </nav>
        </MotionConfig>

        <div className="mt-auto space-y-3">
          <div className="rounded-2xl border border-emerald-200/10 bg-emerald-200/[.035] p-3">
            <div className="flex items-center gap-2 text-[11px] text-emerald-100/80"><span className="status-dot" /> Approval workflow</div>
            <p className="mt-1 text-[10px] leading-4 muted">Repository writes always wait for your approval.</p>
          </div>
          <div className="flex items-center gap-3 rounded-2xl border border-white/[.07] bg-white/[.035] p-3">
            <div className="guest-avatar">G</div>
            <div className="min-w-0">
              <p className="text-xs font-medium">Guest user</p>
              <p className="mt-0.5 text-[10px] muted">This browser session</p>
            </div>
          </div>
          <p className="px-2 text-[9px] muted">Free · BYOK · Self-hostable</p>
        </div>
      </aside>

      <main className="min-w-0 flex-1 pb-24 lg:pb-0">
        <header className="topbar glass sticky top-3 z-30 mb-5 flex min-h-[66px] items-center justify-between rounded-[24px] px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/dashboard" className="brand-mark lg:hidden" aria-label="Dokter Repo home"><Sparkles size={17} /></Link>
            <div className="min-w-0">
              <p className="text-[9px] uppercase tracking-[.16em] muted">PERSONAL WORKSPACE / {title.toUpperCase()}</p>
              <p className="mt-1 truncate text-sm font-semibold">{title === "Home" ? "Overview" : title}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="guest-pill"><span className="guest-dot" /> Guest mode</span>
            <Link href="/settings" className="topbar-icon" aria-label="Open settings"><Settings2 size={16} /></Link>
          </div>
        </header>

        <div className="px-1 pb-6 sm:px-2">{children}</div>
        <footer className="border-t border-white/[.05] px-2 py-4 text-[9px] muted">© 2026 Dokter Repo · Your AI Repository Engineer</footer>
      </main>

      <MotionConfig reducedMotion="user">
        <nav aria-label="Mobile navigation" className="mobile-tabbar glass fixed bottom-3 left-3 right-3 z-40 grid grid-cols-5 rounded-[24px] p-1.5 lg:hidden">
          {links.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link key={item.href} href={item.href} className={`mobile-tab relative flex min-w-0 flex-col items-center justify-center gap-1 rounded-[17px] px-1 py-2 text-[9px] transition ${active ? "text-white" : "text-white/45"}`} aria-current={active ? "page" : undefined}>
                {active && <motion.span layoutId="mobile-active-nav" className="absolute inset-0 -z-10 rounded-[17px] bg-white/[.09]" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                <item.icon size={17} strokeWidth={active ? 2.1 : 1.7} />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </MotionConfig>
    </div>
  );
}
