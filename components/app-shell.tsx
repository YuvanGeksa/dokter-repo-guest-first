"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, MotionConfig } from "framer-motion";
import { Activity, Bot, GitBranch, LayoutDashboard, Settings2 } from "lucide-react";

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
      <aside className="desktop-sidebar glass hidden h-[calc(100dvh-2.5rem)] w-[248px] shrink-0 flex-col rounded-xl p-3 lg:sticky lg:top-5 lg:flex">
        <Link href="/dashboard" className="flex items-center gap-3 rounded-lg px-2 py-3">
          <div className="brand-mark"><img src="/favicon.svg" alt="" width={22} height={22} /></div>
          <div className="min-w-0">
            <p className="text-sm font-semibold tracking-tight">Dokter Repo</p>
          </div>
        </Link>
        <MotionConfig reducedMotion="user">
          <nav aria-label="Main navigation" className="space-y-1 mt-4">
            {links.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link key={item.href} href={item.href} className={`nav-link relative flex items-center gap-3 rounded-xl px-3 py-3 text-xs transition ${active ? "text-white" : "text-white/48 hover:bg-white/[.045] hover:text-white"}`} aria-current={active ? "page" : undefined}>
                  {active && <motion.span layoutId="active-nav" className="absolute inset-0 -z-10 rounded-xl border border-white/10 bg-white/[.075]" transition={{ type: "spring", stiffness: 380, damping: 32 }} />}
                  <item.icon size={16} strokeWidth={1.8} />
                  {item.label === "Home" ? "Overview" : item.label}
                </Link>
              );
            })}
          </nav>
        </MotionConfig>

        <div className="mt-auto space-y-3">
          <p className="px-3 text-xs muted">Repository writes need your approval.</p>
          <div className="flex items-center gap-3 rounded-lg border border-white/[.07] bg-white/[.035] p-3">
            <div className="guest-avatar">G</div>
            <div className="min-w-0">
              <p className="text-xs font-medium">Guest user</p>
              <p className="mt-0.5 text-xs muted">This browser session</p>
            </div>
          </div>
        </div>
      </aside>

      <main className="min-w-0 flex-1 pb-24 lg:pb-0">
        <header className="topbar glass sticky top-3 z-30 mb-5 flex min-h-[66px] items-center justify-between rounded-xl px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/dashboard" className="brand-mark lg:hidden" aria-label="Dokter Repo home"><img src="/favicon.svg" alt="" width={22} height={22} /></Link>
            <div className="min-w-0">
              <p className="mt-1 truncate text-sm font-semibold">{title === "Home" ? "Overview" : title}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="guest-pill"><span className="guest-dot" /> Guest mode</span>
            <Link href="/settings" className="topbar-icon" aria-label="Open settings"><Settings2 size={16} /></Link>
          </div>
        </header>

        <div className="px-1 pb-6 sm:px-2">{children}</div>
      </main>

      <MotionConfig reducedMotion="user">
        <nav aria-label="Mobile navigation" className="mobile-tabbar glass fixed bottom-2 left-2 right-2 z-40 grid grid-cols-5 rounded-xl p-1.5 lg:hidden">
          {links.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link key={item.href} href={item.href} className={`mobile-tab relative flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-xs transition ${active ? "text-white" : "text-white/45"}`} aria-current={active ? "page" : undefined}>
                {active && <motion.span layoutId="mobile-active-nav" className="absolute inset-0 -z-10 rounded-lg bg-white/[.09]" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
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
