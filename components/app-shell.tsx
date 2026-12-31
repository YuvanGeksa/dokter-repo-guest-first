"use client";

import { GlassRefraction } from "@/components/glass-refraction";
import { NetworkStatus } from "@/components/widgets";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import { Activity, Bot, GitBranch, LayoutDashboard, Menu, PanelLeft, Settings2, X } from "lucide-react";

const links = [
  { href: "/dashboard", label: "Home", icon: LayoutDashboard },
  { href: "/repositories", label: "Repos", icon: GitBranch },
  { href: "/agent", label: "Agent", icon: Bot },
  { href: "/activity", label: "Activity", icon: Activity },
  { href: "/settings", label: "Settings", icon: Settings2 },
];

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = "cubic-bezier(0.22, 1, 0.36, 1)";

const spring = { type: "spring", stiffness: 380, damping: 34 } as const;

function Nav({ pathname, id, onPick }: { pathname: string; id: string; onPick?: () => void }) {
  return (
    <nav aria-label="Main navigation" className="mt-4 space-y-1">
      {links.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const name = item.label === "Home" ? "Overview" : item.label;
        return (
          <Link key={item.href} href={item.href} onClick={onPick} data-tip={name} aria-label={name} aria-current={active ? "page" : undefined} className={`nav-link relative flex items-center gap-3 rounded-xl px-3 py-3 text-xs transition ${active ? "text-white" : "text-white/60 hover:bg-white/[.045] hover:text-white"}`}>
            {active && <motion.span layoutId={id} className="absolute inset-0 -z-10 rounded-xl nav-active" transition={spring} />}
            <item.icon size={16} strokeWidth={1.8} className="shrink-0" />
            <span className="rail-label">{name}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const page = useRef<HTMLDivElement>(null);
  const exit = useRef<Animation>(undefined);
  const last = useRef(pathname);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const [open, setOpen] = useState(false);
  const [rail, setRail] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  useEffect(() => setRail("rail" in document.documentElement.dataset), []);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const button = menu.current;
    const wide = matchMedia("(min-width: 1024px)");
    const close = () => setOpen(false);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.documentElement.style.overflow = "hidden";
    window.addEventListener("keydown", key);
    wide.addEventListener("change", close);
    document.querySelector<HTMLElement>("#drawer a")?.focus();
    return () => {
      document.documentElement.style.overflow = "";
      window.removeEventListener("keydown", key);
      wide.removeEventListener("change", close);
      button?.focus();
    };
  }, [open]);
  function toggleRail() {
    const next = !rail;
    document.documentElement.toggleAttribute("data-rail", next);
    try { localStorage.setItem("sidebar", next ? "rail" : "full"); } catch { /* not saved */ }
    setRail(next);
  }

  // Pause effects while they are outside the viewport. globals.css does the pausing.
  useEffect(() => {
    const targets = document.querySelectorAll(".glass-stage, [data-spot], .pulse");
    const seen = new IntersectionObserver((entries) => entries.forEach((e) => e.target.toggleAttribute("data-offscreen", !e.isIntersecting)));
    targets.forEach((el) => seen.observe(el));
    return () => { seen.disconnect(); targets.forEach((el) => el.removeAttribute("data-offscreen")); };
  }, [pathname]);

  // Enter animation. Also covers browser back and forward.
  useLayoutEffect(() => {
    exit.current?.cancel();
    if (last.current === pathname) return;
    last.current = pathname;
    if (!calm()) page.current?.animate([{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: ease });
  }, [pathname]);

  useEffect(() => {
    const onScroll = () => document.documentElement.toggleAttribute("data-scrolled", window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Fade the current page out, then navigate. Only for in-app routes, never /api or /auth.
  function navigate(e: React.MouseEvent) {
    const href = (e.target as Element).closest("a")?.getAttribute("href");
    const el = page.current;
    if (!el || !href || !links.some((l) => l.href === href) || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    exit.current?.cancel();
    if (href === pathname || calm()) return;
    e.preventDefault();
    const out = el.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-8px)" }], { duration: 130, easing: "ease-in", fill: "forwards" });
    exit.current = out;
    // The timeout keeps content from staying invisible if navigation stalls.
    out.onfinish = () => { router.push(href); window.setTimeout(() => out.cancel(), 1500); };
  }

  // Mouse reflections follow the pointer; touch only lights the point that was pressed.
  function light(e: React.PointerEvent) {
    if ((e.type === "pointermove" && e.pointerType !== "mouse") || frame.current || calm() || document.documentElement.dataset.glass === "low") return;
    const glass = (e.target as Element).closest<HTMLElement>(".glass,[data-spot]");
    if (!glass) return;
    const { clientX, clientY } = e;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const box = glass.getBoundingClientRect();
      glass.style.setProperty("--x", `${clientX - box.left}px`);
      glass.style.setProperty("--y", `${clientY - box.top}px`);
    });
  }
  const title = links.find((item) => item.href === pathname)?.label ?? "Workspace";

  if (pathname === "/setup" || pathname === "/login") return <>{children}</>;

  return (
    <div onClickCapture={navigate} onPointerDown={light} onPointerMove={light} className="app-frame mx-auto flex min-h-screen max-w-[1600px] gap-4 p-3 sm:gap-5 sm:p-5">
      <GlassRefraction />
      <aside inert={open} className="desktop-sidebar glass hidden h-[calc(100dvh-2.5rem)] shrink-0 flex-col rounded-xl p-3 lg:sticky lg:top-5 lg:flex">
        <Link href="/dashboard" className="flex items-center gap-3 rounded-lg px-2 py-3">
          <div className="brand-mark"><img src="/favicon.svg" alt="" width={22} height={22} /></div>
          <div className="rail-label min-w-0">
            <p className="text-sm font-semibold tracking-tight">Dokter Repo</p>
          </div>
        </Link>
        <MotionConfig reducedMotion="user"><Nav pathname={pathname} id="active-nav" /></MotionConfig>

        <div className="mt-auto space-y-3">
          <button type="button" onClick={toggleRail} aria-expanded={!rail} aria-label={rail ? "Expand sidebar" : "Collapse sidebar"} data-tip="Expand sidebar" className="nav-link relative flex items-center gap-3 rounded-xl px-3 py-3 text-xs text-white/70"><PanelLeft size={16} className="shrink-0" /><span className="rail-label">Collapse sidebar</span></button>
          <p className="rail-label px-3 text-xs muted">Repository writes need your approval.</p>
          <div className="flex items-center gap-3 rounded-lg border border-white/[.07] bg-white/[.035] p-3">
            <div className="guest-avatar">G</div>
            <div className="rail-label min-w-0">
              <p className="text-xs font-medium">Guest user</p>
              <p className="mt-0.5 text-xs muted">This browser session</p>
            </div>
          </div>
        </div>
      </aside>

      <main inert={open} className="app-main min-w-0 flex-1">
        <header className="topbar glass sticky top-3 z-30 mb-5 flex min-h-[66px] items-center justify-between rounded-xl px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <button ref={menu} type="button" onClick={() => setOpen(true)} aria-label="Open navigation" aria-expanded={open} aria-controls="drawer" className="topbar-icon lg:hidden"><Menu size={18} /></button>
            <div className="min-w-0">
              <p className="mt-1 truncate text-sm font-semibold">{title === "Home" ? "Overview" : title}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <NetworkStatus />
            <Link href="/settings" className="topbar-icon" aria-label="Open settings"><Settings2 size={16} /></Link>
          </div>
        </header>

        <div ref={page} className="px-1 pb-6 sm:px-2">{children}</div>
      </main>

      <MotionConfig reducedMotion="user">
        <AnimatePresence>
          {open && <motion.div key="veil" aria-hidden="true" onClick={() => setOpen(false)} className="fixed inset-0 z-40 bg-black/55 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />}
          {open && (
            <motion.div key="drawer" id="drawer" role="dialog" aria-modal="true" aria-label="Navigation" className="glass drawer lg:hidden" initial={{ x: "-105%" }} animate={{ x: 0 }} exit={{ x: "-105%" }} transition={spring}>
              <div className="flex items-center justify-between pl-3"><p className="text-sm font-semibold">Dokter Repo</p><button type="button" onClick={() => setOpen(false)} aria-label="Close navigation" className="topbar-icon"><X size={18} /></button></div>
              <Nav pathname={pathname} id="drawer-active" onPick={() => setOpen(false)} />
            </motion.div>
          )}
        </AnimatePresence>
      </MotionConfig>
    </div>
  );
}
