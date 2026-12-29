"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

function watchNetwork(notify: () => void) {
  window.addEventListener("online", notify); window.addEventListener("offline", notify);
  return () => { window.removeEventListener("online", notify); window.removeEventListener("offline", notify); };
}

/** Browser connectivity only. It says nothing about GitHub or Supabase. */
export function NetworkStatus() {
  const online = useSyncExternalStore<boolean | null>(watchNetwork, () => navigator.onLine, () => null);
  return (
    <span role="status" className="guest-pill">
      <span aria-hidden="true" className="pulse" data-state={online === null ? "wait" : online ? "on" : "off"} />
      {online === null ? "Checking network" : online ? "Network online" : "Network offline"}
    </span>
  );
}

export function Counter({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setShown(value); return; }
    let frame = 0;
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      seen.disconnect();
      const start = performance.now();
      const step = (now: number) => {
        const k = Math.max(0, Math.min((now - start) / 900, 1));
        setShown(Math.round(value * (1 - (1 - k) ** 3)));
        if (k < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    });
    seen.observe(ref.current!);
    return () => { seen.disconnect(); cancelAnimationFrame(frame); };
  }, [value]);
  return <><span ref={ref} aria-hidden="true">{shown.toLocaleString("en-US")}</span><span className="sr-only">{value.toLocaleString("en-US")}</span></>;
}

/** Count comes from the existing GitHub route; unknown stays unknown. */
export function RepoCount() {
  const [state, setState] = useState<{ count?: number; note: string }>({ note: "Checking GitHub" });
  useEffect(() => {
    fetch("/api/github", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "repos" }) })
      .then(async (r) => {
        const data = await r.json();
        if (r.ok && Array.isArray(data.repos)) setState({ count: data.repos.length, note: data.truncated ? "First 100 per installation" : "Available through GitHub" });
        else setState({ note: r.status === 409 ? "Connect GitHub to see this" : "Could not load from GitHub" });
      })
      .catch(() => setState({ note: "Could not load from GitHub" }));
  }, []);
  return <><p className="mt-4 text-3xl font-semibold tabular-nums">{state.count === undefined ? "—" : <Counter value={state.count} />}</p><p className="mt-1 text-xs muted">{state.note}</p></>;
}

export type Point = { label: string; value: number };

export function Sparkline({ points, name }: { points: Point[]; name: string }) {
  const [at, setAt] = useState<number | null>(null);
  if (points.length < 2) return <p className="mt-3 text-xs muted">History unavailable</p>;
  if (!points.some((p) => p.value)) return <p className="mt-3 text-xs muted">No {name} in the last {points.length} days</p>;

  const max = Math.max(...points.map((p) => p.value));
  const xy = points.map((p, i) => [(i * 100) / (points.length - 1), 32 - (p.value / max) * 28]);
  const line = xy.reduce((d, [x, y], i) => {
    if (!i) return `M${x},${y}`;
    const [px, py] = xy[i - 1], mid = (px + x) / 2;
    return `${d}C${mid},${py} ${mid},${y} ${x},${y}`;
  }, "");
  const last = points.length - 1;
  const pick = (e: React.PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - box.left) / box.width) * last))));
  };

  return (
    <div
      className="spark" tabIndex={0} role="group"
      aria-label={`${name}, last ${points.length} days, ${points.reduce((n, p) => n + p.value, 0)} in total. Use arrow keys to read each day.`}
      onPointerMove={(e) => e.pointerType === "mouse" && pick(e)} onPointerUp={pick}
      onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}
      onFocus={() => setAt((i) => i ?? last)} onBlur={() => setAt(null)}
      onKeyDown={(e) => {
        const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (move) { e.preventDefault(); setAt((i) => Math.max(0, Math.min(last, (i ?? last) + move))); }
        if (e.key === "Escape") setAt(null);
      }}
    >
      <svg viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
        <linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#a9b8ff" stopOpacity=".3" /><stop offset="1" stopColor="#a9b8ff" stopOpacity="0" /></linearGradient>
        <path d={`${line}L100,36L0,36Z`} fill="url(#spark-fill)" />
        <path d={line} fill="none" stroke="#c3ceff" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <span role="status">
        {at !== null && <>
          <span className="spark-dot" style={{ left: `${xy[at][0]}%`, top: `${(xy[at][1] / 36) * 100}%` }} />
          <span className="glass spark-tip" style={{ left: `${xy[at][0]}%`, translate: `-${xy[at][0]}% 0` }}>{points[at].label}: {points[at].value}</span>
        </>}
      </span>
    </div>
  );
}
