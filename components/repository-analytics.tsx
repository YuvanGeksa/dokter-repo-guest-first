"use client";

import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clock3, Globe, Layers, LockKeyhole } from "lucide-react";

type RepoForAnalytics = {
  name: string;
  private: boolean;
  pushedAt: string | null;
};

export type RepositoryActivityWeek = {
  week: string;
  total: number;
};

type KPIValues = {
  total: number;
  public: number;
  private: number;
  recentlyUpdated: number;
};

function getKPIValues(repositories: RepoForAnalytics[]): KPIValues {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  return {
    total: repositories.length,
    public: repositories.filter((repo) => !repo.private).length,
    private: repositories.filter((repo) => repo.private).length,
    recentlyUpdated: repositories.filter((repo) => {
      if (!repo.pushedAt) return false;
      const timestamp = Date.parse(repo.pushedAt);
      return Number.isFinite(timestamp) && timestamp >= cutoff && timestamp <= Date.now();
    }).length,
  };
}

export function RepositoryKpis({
  repositories,
  alreadyAnimated,
  onAnimationStart,
}: {
  repositories: RepoForAnalytics[];
  alreadyAnimated: boolean;
  onAnimationStart: () => void;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const started = useRef(alreadyAnimated);
  const target = getKPIValues(repositories);
  const targetRef = useRef(target);
  targetRef.current = target;
  const onAnimationStartRef = useRef(onAnimationStart);
  onAnimationStartRef.current = onAnimationStart;
  const [values, setValues] = useState<KPIValues>(() => alreadyAnimated
    ? target
    : { total: 0, public: 0, private: 0, recentlyUpdated: 0 });

  useEffect(() => {
    if (started.current) return;

    const node = sectionRef.current;
    if (!node) return;
    let frame = 0;
    let observer: IntersectionObserver | undefined;

    const animate = () => {
      if (started.current) return;
      started.current = true;
      onAnimationStartRef.current();
      const destination = targetRef.current;
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      if (reduceMotion) {
        setValues(destination);
        return;
      }

      const startTime = performance.now();
      const duration = 950;
      const tick = (now: number) => {
        const progress = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        const current = targetRef.current;
        setValues({
          total: Math.round(current.total * eased),
          public: Math.round(current.public * eased),
          private: Math.round(current.private * eased),
          recentlyUpdated: Math.round(current.recentlyUpdated * eased),
        });
        if (progress < 1) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };

    if (typeof IntersectionObserver === "undefined") {
      animate();
    } else {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer?.disconnect();
          animate();
        }
      }, { threshold: 0.25 });
      observer.observe(node);
    }

    return () => {
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
    // This component is mounted once for the repository-list visit. The target
    // values and callback are read from refs so refreshes do not restart it.
  }, [alreadyAnimated]);

  useEffect(() => {
    if (!started.current) return;
    // Defer the state sync to the next frame. This avoids a synchronous
    // setState inside an effect while keeping a refreshed target in sync.
    const frame = requestAnimationFrame(() => setValues(targetRef.current));
    return () => cancelAnimationFrame(frame);
  }, [target.total, target.public, target.private, target.recentlyUpdated]);

  const metrics = [
    { label: "Total repositories", value: values.total, icon: Layers, hint: "Connected to GitHub" },
    { label: "Public repositories", value: values.public, icon: Globe, hint: "Publicly visible" },
    { label: "Private repositories", value: values.private, icon: LockKeyhole, hint: "Private access" },
    { label: "Recently updated", value: values.recentlyUpdated, icon: Clock3, hint: "Pushed in 30 days" },
  ];

  return <section ref={sectionRef} aria-label="Repository analytics" className="space-y-2">
    <div className="flex items-center justify-between gap-2 px-0.5">
      <h2 className="text-xs font-medium">Repository overview</h2>
      <span className="muted text-[10px]">Live GitHub data</span>
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {metrics.map(({ label, value, icon: Icon, hint }) => <div key={label} className="glass-panel min-w-0 rounded-xl px-3 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="muted truncate text-[11px]">{label}</span>
          <Icon aria-hidden="true" className="shrink-0 text-[var(--faint)]" size={14} strokeWidth={1.7} />
        </div>
        <p className="mt-1 text-[1.35rem] font-semibold leading-none tabular-nums" aria-label={`${value} ${label.toLowerCase()}`}>
          <span aria-hidden="true">{value.toLocaleString()}</span>
        </p>
        <p className="muted mt-1.5 text-[10px]">{hint}</p>
      </div>)}
    </div>
  </section>;
}

const CHART_WIDTH = 180;
const CHART_HEIGHT = 58;
const CHART_PADDING = 6;
const TOOLTIP_WIDTH = 144;

type ChartPoint = { x: number; y: number };

function makePoints(weeks: RepositoryActivityWeek[]): ChartPoint[] {
  const max = Math.max(1, ...weeks.map((week) => week.total));
  const innerHeight = CHART_HEIGHT - CHART_PADDING * 2;
  return weeks.map((week, index) => ({
    x: CHART_PADDING + (index / Math.max(1, weeks.length - 1)) * (CHART_WIDTH - CHART_PADDING * 2),
    y: CHART_HEIGHT - CHART_PADDING - (week.total / max) * innerHeight,
  }));
}

function makeSmoothPath(points: ChartPoint[]) {
  if (!points.length) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let index = 1; index < points.length - 1; index++) {
    const previous = points[index];
    const next = points[index + 1];
    const midX = (previous.x + next.x) / 2;
    const midY = (previous.y + next.y) / 2;
    path += ` Q ${previous.x} ${previous.y} ${midX} ${midY}`;
  }
  const last = points[points.length - 1];
  path += ` T ${last.x} ${last.y}`;
  return path;
}

function formatWeek(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unknown date";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
}

const RepositorySparkline = memo(function RepositorySparkline({
  activity,
  loading,
}: {
  activity?: RepositoryActivityWeek[];
  loading: boolean;
}) {
  const chartRef = useRef<SVGSVGElement>(null);
  const id = `repo-activity-${useId().replace(/:/g, "")}`;
  const points = useMemo(() => makePoints(activity ?? []), [activity]);
  const linePath = useMemo(() => makeSmoothPath(points), [points]);
  const fillPath = useMemo(() => points.length > 1
    ? `${linePath} L ${points[points.length - 1].x} ${CHART_HEIGHT} L ${points[0].x} ${CHART_HEIGHT} Z`
    : "", [linePath, points]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const [tooltip, setTooltip] = useState<{ left: number; top: number; above: boolean } | null>(null);

  const nearestPoint = (clientX: number) => {
    const rect = chartRef.current?.getBoundingClientRect();
    if (!rect || !activity?.length) return 0;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(ratio * (activity.length - 1));
  };

  useEffect(() => {
    if (activeIndex === null || !points[activeIndex]) return;
    let frame = 0;
    const update = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = chartRef.current?.getBoundingClientRect();
        const point = points[activeIndex];
        if (!rect || !point) return;
        const x = rect.left + (point.x / CHART_WIDTH) * rect.width;
        const y = rect.top + (point.y / CHART_HEIGHT) * rect.height;
        if (y < 0 || y > window.innerHeight) {
          setTooltip(null);
          return;
        }
        const halfWidth = TOOLTIP_WIDTH / 2;
        const left = Math.min(window.innerWidth - halfWidth - 8, Math.max(halfWidth + 8, x));
        const tooltipHeight = 48;
        const above = y > 86 || y > window.innerHeight - tooltipHeight - 12;
        const top = above
          ? Math.max(tooltipHeight + 8, y - 9)
          : Math.max(8, Math.min(window.innerHeight - tooltipHeight - 8, y + 13));
        setTooltip({ left, top, above });
      });
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [activeIndex, points]);

  useEffect(() => {
    if (!pinned) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && chartRef.current?.parentElement?.contains(target)) return;
      setPinned(false);
      setActiveIndex(null);
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, [pinned]);

  if (loading) return <span className="repo-sparkline-state" role="status">Loading weekly statistics…</span>;
  if (!activity || activity.length < 2) return <span className="repo-sparkline-state" role="status">Weekly activity unavailable</span>;
  if (activity.every((week) => week.total === 0)) return <span className="repo-sparkline-state" role="status">No commits reported in this window</span>;

  const selected = activeIndex === null ? null : activity[activeIndex];
  const selectedLabel = selected ? `Week of ${formatWeek(selected.week)}: ${selected.total} commits` : "";

  return <>
    <span
      role="group"
      tabIndex={0}
      aria-label="Repository commits per week over the last 12 weeks. Use left and right arrow keys to inspect values."
      className="repo-sparkline-hitarea relative flex h-[62px] w-full min-w-0 touch-pan-y items-center justify-center rounded-lg outline-none transition-colors focus-visible:ring-1 focus-visible:ring-[var(--accent-blue)]"
      onPointerDown={(event) => {
        event.stopPropagation();
        const next = nearestPoint(event.clientX);
        if (pinned && activeIndex === next) {
          setPinned(false);
          setActiveIndex(null);
        } else {
          setPinned(true);
          setActiveIndex(next);
        }
      }}
      onPointerMove={(event) => {
        event.stopPropagation();
        if (event.pointerType === "mouse" && !pinned) setActiveIndex(nearestPoint(event.clientX));
      }}
      onPointerUp={(event) => event.stopPropagation()}
      onPointerCancel={() => { setPinned(false); setActiveIndex(null); }}
      onPointerLeave={() => { if (!pinned) setActiveIndex(null); }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") { setPinned(false); setActiveIndex(null); return; }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          setPinned((current) => !current);
          setActiveIndex((current) => current ?? 0);
          return;
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          setPinned(true);
          setActiveIndex((current) => {
            const index = current ?? 0;
            return Math.min(activity.length - 1, Math.max(0, index + (event.key === "ArrowRight" ? 1 : -1)));
          });
        }
      }}
      onBlur={() => { if (!pinned) setActiveIndex(null); }}
      title={selectedLabel || "Weekly GitHub commit activity"}
    >
      <svg ref={chartRef} aria-hidden="true" viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} preserveAspectRatio="none" width="100%" height={CHART_HEIGHT} className="overflow-visible">
        <defs>
          <linearGradient id={`${id}-stroke`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--accent-blue)" stopOpacity=".58" />
            <stop offset="100%" stopColor="var(--accent-cyan, var(--accent-blue))" stopOpacity=".95" />
          </linearGradient>
          <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent-blue)" stopOpacity=".23" />
            <stop offset="100%" stopColor="var(--accent-blue)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={fillPath} fill={`url(#${id}-fill)`} />
        <path d={linePath} fill="none" stroke={`url(#${id}-stroke)`} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        {points.length > 0 && <circle cx={points[points.length - 1].x} cy={points[points.length - 1].y} r="2.2" fill="#e0e7ff" stroke="var(--surface, #10131b)" strokeWidth="1.1" />}
        {activeIndex !== null && points[activeIndex] && <>
          <line x1={points[activeIndex].x} x2={points[activeIndex].x} y1="2" y2={CHART_HEIGHT - 2} stroke="var(--accent-blue)" strokeOpacity=".35" strokeDasharray="2 2" />
          <circle cx={points[activeIndex].x} cy={points[activeIndex].y} r="3.1" fill="var(--accent-blue)" stroke="var(--surface, #10131b)" strokeWidth="1.4" />
        </>}
      </svg>
    </span>
    {tooltip && selected && typeof document !== "undefined" && createPortal(
      <div
        role="status"
        className="pointer-events-none fixed z-[120] min-w-[112px] rounded-lg border border-[var(--edge)] bg-[var(--surface)] px-2.5 py-2 text-[10px] shadow-2xl backdrop-blur-xl"
        style={{ left: tooltip.left, top: tooltip.top, width: TOOLTIP_WIDTH, transform: tooltip.above ? "translate(-50%, -100%)" : "translate(-50%, 0)", transition: "left 90ms ease-out, top 90ms ease-out" }}
      >
        <p className="font-medium tabular-nums">{selected.total.toLocaleString()} {selected.total === 1 ? "commit" : "commits"}</p>
        <p className="muted mt-0.5">Week of {formatWeek(selected.week)}</p>
      </div>,
      document.body,
    )}
  </>;
});

export function RepositoryActivitySparkline({
  activity,
  loading,
}: {
  activity?: RepositoryActivityWeek[];
  loading: boolean;
}) {
  return <RepositorySparkline activity={activity} loading={loading} />;
}
