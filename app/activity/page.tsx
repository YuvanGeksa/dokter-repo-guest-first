"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from "framer-motion";
import {
  Activity,
  AlertCircle,
  CalendarDays,
  ChevronRight,
  CircleDot,
  Clock3,
  GitBranch,
  GitCommitHorizontal,
  Github,
  RefreshCw,
  TrendingUp,
} from "lucide-react";
import { Counter } from "@/components/widgets";

type Repository = {
  name: string;
  private: boolean;
  branch: string;
  description: string | null;
  language: string | null;
  pushedAt: string | null;
};

type Week = { week: string; total: number };
type RepositoryResult = { repo: string; weeks: Week[] };
type Warning = { repository?: string; message: string; status?: number | null };
type Snapshot = {
  login: string;
  repositories: Repository[];
  results: RepositoryResult[];
  weekly: Week[];
  totalCommits: number;
  activeRepositories: number;
  activeWeeks: number;
  busiestWeek: Week | null;
  warnings: Warning[];
  complete: boolean;
};

type ScreenState =
  | { kind: "loading" }
  | { kind: "disconnected" }
  | { kind: "error"; message: string }
  | { kind: "empty"; login: string }
  | { kind: "ready"; snapshot: Snapshot };

const formatNumber = (value: number) => value.toLocaleString("en-US");

function formatWeek(value: string, includeYear = false) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unknown week";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(includeYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  }).format(date);
}

function safeMessage(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, 220)
    : fallback;
}

function isValidWeek(value: unknown): value is Week {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.week === "string" && Number.isFinite(Date.parse(record.week)) &&
    typeof record.total === "number" && Number.isSafeInteger(record.total) && record.total >= 0;
}

function makeSnapshot(login: string, repositories: Repository[], results: RepositoryResult[], warnings: Warning[]): Snapshot {
  const weeklyTotals = new Map<string, number>();
  let totalCommits = 0;
  let activeRepositories = 0;

  for (const result of results) {
    const repositoryTotal = result.weeks.reduce((sum, week) => sum + week.total, 0);
    totalCommits += repositoryTotal;
    if (repositoryTotal > 0) activeRepositories += 1;
    for (const week of result.weeks) {
      const key = new Date(week.week).toISOString();
      weeklyTotals.set(key, (weeklyTotals.get(key) ?? 0) + week.total);
    }
  }

  const weekly = [...weeklyTotals.entries()]
    .map(([week, total]) => ({ week, total }))
    .sort((a, b) => Date.parse(a.week) - Date.parse(b.week))
    .slice(-12);
  const busiestWeek = weekly.some((week) => week.total > 0)
    ? weekly.reduce((best, week) => week.total > best.total ? week : best, weekly[0])
    : null;

  return {
    login,
    repositories,
    results,
    weekly,
    totalCommits,
    activeRepositories,
    activeWeeks: weekly.filter((week) => week.total > 0).length,
    busiestWeek,
    warnings,
    complete: warnings.length === 0 && results.length === repositories.length,
  };
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json().catch(() => ({}));
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function useGitHubWrapped() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [state, setState] = useState<ScreenState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    setState({ kind: "loading" });

    async function load() {
      try {
        const reposResponse = await fetch("/api/github", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "repos" }),
          signal: controller.signal,
        });
        const reposData = await readJson(reposResponse);
        if (reposResponse.status === 409) {
          if (current) setState({ kind: "disconnected" });
          return;
        }
        if (!reposResponse.ok) {
          throw new Error(safeMessage(reposData.error, "Could not load the connected GitHub account."));
        }
        if (typeof reposData.login !== "string" || !Array.isArray(reposData.repos)) {
          throw new Error("GitHub returned an invalid account or repository response.");
        }
        const login = reposData.login;

        const repositories: Repository[] = [];
        const seenRepositories = new Set<string>();
        for (const rawRepository of reposData.repos) {
          if (!rawRepository || typeof rawRepository !== "object" || Array.isArray(rawRepository)) {
            throw new Error("GitHub returned an invalid repository entry.");
          }
          const repository = rawRepository as Record<string, unknown>;
          if (typeof repository.name !== "string" || !repository.name.trim()) {
            throw new Error("GitHub returned a repository without a valid name.");
          }
          const name = repository.name.trim();
          if (seenRepositories.has(name.toLowerCase())) {
            throw new Error("GitHub returned duplicate repository entries.");
          }
          seenRepositories.add(name.toLowerCase());
          repositories.push({
            name,
            private: repository.private === true,
            branch: typeof repository.branch === "string" ? repository.branch : "",
            description: typeof repository.description === "string" ? repository.description : null,
            language: typeof repository.language === "string" ? repository.language : null,
            pushedAt: typeof repository.pushedAt === "string" ? repository.pushedAt : null,
          });
        }

        if (!repositories.length) {
          if (current) setState({ kind: "empty", login });
          return;
        }

        const results: RepositoryResult[] = [];
        const warnings: Warning[] = [];

        // The existing API accepts at most 100 repositories per activity request.
        for (let offset = 0; offset < repositories.length; offset += 100) {
          if (controller.signal.aborted) return;
          const chunk = repositories.slice(offset, offset + 100);
          let activityResponse: Response;
          let activityData: Record<string, unknown>;
          try {
            activityResponse = await fetch("/api/github", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ op: "activity", repositories: chunk.map((repository) => repository.name) }),
              signal: controller.signal,
            });
            activityData = await readJson(activityResponse);
          } catch (error) {
            if (controller.signal.aborted) return;
            const message = error instanceof Error ? error.message : "Could not retrieve commit activity.";
            warnings.push(...chunk.map((repository) => ({ repository: repository.name, message: safeMessage(message, "Could not retrieve commit activity.") })));
            continue;
          }

          if (activityResponse.status === 409) {
            if (current) setState({ kind: "disconnected" });
            return;
          }
          if (!activityResponse.ok) {
            const message = safeMessage(activityData.error, `GitHub activity request failed (HTTP ${activityResponse.status}).`);
            warnings.push(...chunk.map((repository) => ({ repository: repository.name, message, status: activityResponse.status })));
            continue;
          }
          if (!Array.isArray(activityData.activities)) {
            warnings.push(...chunk.map((repository) => ({ repository: repository.name, message: "GitHub returned an invalid activity response." })));
            continue;
          }

          const expected = new Set(chunk.map((repository) => repository.name.toLowerCase()));
          const byRepository = new Map<string, Record<string, unknown>>();
          for (const item of activityData.activities) {
            if (!item || typeof item !== "object" || Array.isArray(item)) {
              warnings.push({ message: "GitHub returned an unreadable repository activity item." });
              continue;
            }
            const record = item as Record<string, unknown>;
            if (typeof record.repo !== "string" || !expected.has(record.repo.toLowerCase())) {
              warnings.push({ message: "GitHub returned activity for an unexpected repository." });
              continue;
            }
            const key = record.repo.toLowerCase();
            if (byRepository.has(key)) {
              warnings.push({ repository: record.repo, message: "GitHub returned duplicate activity records for this repository." });
              continue;
            }
            byRepository.set(key, record);
          }

          for (const repository of chunk) {
            const item = byRepository.get(repository.name.toLowerCase());
            if (!item) {
              warnings.push({ repository: repository.name, message: "No commit activity result was returned for this repository." });
              continue;
            }
            if (item.error !== undefined && item.error !== null) {
              if (typeof item.error === "object" && !Array.isArray(item.error)) {
                const error = item.error as Record<string, unknown>;
                warnings.push({
                  repository: repository.name,
                  status: typeof error.status === "number" ? error.status : null,
                  message: safeMessage(error.message, "Commit activity is temporarily unavailable."),
                });
              } else {
                warnings.push({ repository: repository.name, message: "GitHub returned an invalid repository error response." });
              }
              continue;
            }
            if (!Array.isArray(item.weeks) || !item.weeks.every(isValidWeek)) {
              warnings.push({ repository: repository.name, message: "GitHub returned invalid weekly commit activity data." });
              continue;
            }
            if (item.weeks.length === 0) {
              warnings.push({ repository: repository.name, message: "No weekly buckets were returned, so commit activity for this repository cannot be verified." });
              continue;
            }
            const reportedWeekKeys = (item.weeks as Week[]).map((week) => new Date(week.week).toISOString());
            if (new Set(reportedWeekKeys).size !== reportedWeekKeys.length) {
              warnings.push({ repository: repository.name, message: "GitHub returned duplicate week buckets for this repository." });
              continue;
            }
            const weeks = (item.weeks as Week[]).slice(-12).map((week) => ({
              week: new Date(week.week).toISOString(),
              total: week.total,
            }));
            results.push({ repo: repository.name, weeks });
          }
        }

        if (!current || controller.signal.aborted) return;
        setState({ kind: "ready", snapshot: makeSnapshot(login, repositories, results, warnings) });
      } catch (error) {
        if (!current || controller.signal.aborted) return;
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not load GitHub contribution activity.",
        });
      }
    }

    void load();
    return () => {
      current = false;
      controller.abort();
    };
  }, [refreshKey]);

  return { state, refresh: () => setRefreshKey((value) => value + 1) };
}

function MetricCard({
  label,
  value,
  note,
  icon: Icon,
  compact = false,
}: {
  label: string;
  value: number | string;
  note: string;
  icon: typeof GitCommitHorizontal;
  compact?: boolean;
}) {
  return (
    <div className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="muted text-xs">{label}</p>
        <Icon aria-hidden="true" size={15} className="shrink-0 text-white/45" />
      </div>
      <p className={`${compact ? "mt-2 text-xl sm:text-2xl" : "mt-3 text-3xl"} break-words font-semibold leading-none tracking-tight tabular-nums`}>
        {typeof value === "number" ? <Counter value={value} /> : value}
      </p>
      <p className="muted mt-2 text-[11px]">{note}</p>
    </div>
  );
}

function makeLinePath(points: Array<{ x: number; y: number }>) {
  if (!points.length) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  return points.reduce((path, point, index) => {
    if (index === 0) return `M ${point.x} ${point.y}`;
    const previous = points[index - 1];
    const mid = (previous.x + point.x) / 2;
    return `${path} C ${mid} ${previous.y}, ${mid} ${point.y}, ${point.x} ${point.y}`;
  }, "");
}

function CommitTrend({ weeks }: { weeks: Week[] }) {
  const reduceMotion = useReducedMotion();
  const [activeIndex, setActiveIndex] = useState(Math.max(0, weeks.length - 1));
  const points = useMemo(() => {
    const max = Math.max(1, ...weeks.map((week) => week.total));
    return weeks.map((week, index) => ({
      x: weeks.length === 1 ? 500 : 48 + (index / (weeks.length - 1)) * 904,
      y: 218 - (week.total / max) * 166,
    }));
  }, [weeks]);
  const line = useMemo(() => makeLinePath(points), [points]);
  const area = points.length
    ? `${line} L ${points[points.length - 1].x} 228 L ${points[0].x} 228 Z`
    : "";
  const activeWeek = weeks[activeIndex];

  useEffect(() => setActiveIndex(Math.max(0, weeks.length - 1)), [weeks]);

  return (
    <section className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5" aria-labelledby="weekly-trend-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <div className="grid size-8 place-items-center rounded-lg border border-white/10 bg-white/[.045]">
              <TrendingUp size={15} className="text-indigo-200" />
            </div>
            <h2 id="weekly-trend-title" className="text-sm font-semibold">Weekly contribution trend</h2>
          </div>
          <p className="muted mt-1.5 text-xs">Reported commits by week · default branches</p>
        </div>
        <div className="min-w-[112px] rounded-xl border border-white/[.08] bg-white/[.035] px-3 py-2 text-right">
          <p className="muted text-[10px] uppercase tracking-[.12em]">Selected week</p>
          <p className="mt-0.5 text-sm font-semibold tabular-nums">{activeWeek ? formatWeek(activeWeek.week) : "—"}</p>
          <p className="muted text-[10px]">{activeWeek ? `${formatNumber(activeWeek.total)} commits` : "No weekly buckets"}</p>
        </div>
      </div>

      {weeks.length ? (
        <div className="mt-3">
          <div
            className="relative h-[230px] w-full cursor-crosshair rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-indigo-200 sm:h-[260px]"
            role="slider"
            tabIndex={0}
            aria-label="Inspect weekly commit totals"
            aria-orientation="horizontal"
            aria-valuemin={1}
            aria-valuemax={weeks.length}
            aria-valuenow={Math.min(weeks.length, activeIndex + 1)}
            aria-valuetext={activeWeek ? `Week starting ${formatWeek(activeWeek.week, true)}, ${formatNumber(activeWeek.total)} commits` : "No weekly data"}
            onPointerMove={(event) => {
              if (event.pointerType !== "mouse" || weeks.length < 2) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left - bounds.width * 0.048) / (bounds.width * 0.904)));
              setActiveIndex(Math.round(ratio * (weeks.length - 1)));
            }}
            onPointerUp={(event) => {
              if (weeks.length < 2) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left - bounds.width * 0.048) / (bounds.width * 0.904)));
              setActiveIndex(Math.round(ratio * (weeks.length - 1)));
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(0, Math.min(weeks.length - 1, index + (event.key === "ArrowRight" ? 1 : -1))));
              } else if (event.key === "Home") {
                event.preventDefault();
                setActiveIndex(0);
              } else if (event.key === "End") {
                event.preventDefault();
                setActiveIndex(weeks.length - 1);
              }
            }}
          >
            <svg viewBox="0 0 1000 280" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
              <defs>
                <linearGradient id="wrapped-area-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#aab9ff" stopOpacity=".28" />
                  <stop offset="100%" stopColor="#aab9ff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="wrapped-line-stroke" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#91a6ff" />
                  <stop offset="55%" stopColor="#c7ceff" />
                  <stop offset="100%" stopColor="#8de0d1" />
                </linearGradient>
              </defs>
              {[52, 135, 218].map((y) => (
                <line key={y} x1="36" x2="964" y1={y} y2={y} stroke="rgba(255,255,255,.09)" strokeDasharray="3 8" vectorEffect="non-scaling-stroke" />
              ))}
              {area && <motion.path d={area} fill="url(#wrapped-area-fill)" initial={reduceMotion ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.75, ease: "easeOut" }} />}
              {line && <motion.path d={line} fill="none" stroke="url(#wrapped-line-stroke)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" initial={reduceMotion ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.95, ease: "easeOut" }} />}
              {points.map((point, index) => (
                <circle key={`${weeks[index].week}-point`} cx={point.x} cy={point.y} r={activeIndex === index ? 7 : 3.5} fill={activeIndex === index ? "#e7eaff" : "#aab9ff"} stroke="#161b2b" strokeWidth="2" vectorEffect="non-scaling-stroke" />
              ))}
              {weeks.map((week, index) => {
                const shouldLabel = weeks.length <= 6 || index === 0 || index === weeks.length - 1 || index % 3 === 0;
                if (!shouldLabel) return null;
                return <text key={`${week.week}-label`} x={points[index].x} y="263" textAnchor="middle" fill="rgba(220,225,240,.58)" fontSize="14">{formatWeek(week.week)}</text>;
              })}
            </svg>
          </div>
          <p className="muted mt-1 text-[10px]">Tap or move across the chart, or use the left/right arrow keys to inspect each week.</p>
        </div>
      ) : (
        <div className="mt-5 grid min-h-40 place-items-center rounded-xl border border-dashed border-white/10 bg-white/[.02] px-4 text-center">
          <p className="muted text-sm">No weekly commit buckets were returned for this account.</p>
        </div>
      )}
    </section>
  );
}

function LoadingView() {
  return (
    <div className="space-y-5" aria-label="Loading GitHub contribution activity" role="status">
      <div className="h-20 animate-pulse rounded-2xl bg-white/[.045]" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((item) => <div key={item} className="h-28 animate-pulse rounded-2xl bg-white/[.045]" />)}
      </div>
      <div className="h-[330px] animate-pulse rounded-2xl bg-white/[.045]" />
      <span className="sr-only">Loading connected repositories and weekly commit activity.</span>
    </div>
  );
}

export default function ActivityPage() {
  const { state, refresh } = useGitHubWrapped();
  const isLoading = state.kind === "loading";

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto max-w-6xl space-y-5 pb-6 sm:space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="glass grid size-11 shrink-0 place-items-center rounded-xl text-indigo-100" aria-hidden="true">
              <Activity size={19} strokeWidth={1.8} />
            </div>
            <div className="min-w-0">
              <p className="eyebrow">GITHUB CONTRIBUTIONS · LAST 12 WEEKS</p>
              <h1 className="page-title mt-1 break-words">Your GitHub Wrapped</h1>
              <p className="muted mt-1.5 text-sm">A snapshot of weekly commits across your connected repositories.</p>
              {state.kind === "ready" && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-white/65">
                  <Github size={13} aria-hidden="true" /> <span className="font-medium text-white/85">@{state.snapshot.login}</span>
                  <span className="text-white/25">·</span>
                  <span>{state.snapshot.repositories.length} connected {state.snapshot.repositories.length === 1 ? "repository" : "repositories"}</span>
                </p>
              )}
              {state.kind === "empty" && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-white/65"><Github size={13} aria-hidden="true" /> @{state.login}</p>
              )}
            </div>
          </div>
          <button type="button" className="secondary-button shrink-0" onClick={refresh} disabled={isLoading}>
            <RefreshCw size={14} className={isLoading ? "animate-spin" : ""} aria-hidden="true" />
            {isLoading ? "Refreshing" : "Refresh"}
          </button>
        </header>

        <AnimatePresence mode="wait" initial={false}>
          {state.kind === "loading" && <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}><LoadingView /></motion.div>}

          {state.kind === "disconnected" && (
            <motion.section key="disconnected" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="glass-panel rounded-2xl px-5 py-12 text-center sm:px-10">
              <div className="mx-auto grid size-12 place-items-center rounded-2xl border border-white/10 bg-white/[.045]"><Github size={21} className="text-indigo-100" /></div>
              <h2 className="mt-4 text-lg font-semibold">Connect GitHub to see your recap</h2>
              <p className="muted mx-auto mt-2 max-w-md text-sm">Your GitHub account is not connected to this workspace yet. Connect it through the existing Repositories page; no username or second sign-in is needed here.</p>
              <Link href="/repositories" className="primary-button mt-5">Open Repositories <ChevronRight size={15} /></Link>
            </motion.section>
          )}

          {state.kind === "error" && (
            <motion.section key="error" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="glass-panel rounded-2xl px-5 py-10 text-center sm:px-10">
              <AlertCircle size={23} className="mx-auto text-amber-200" />
              <h2 className="mt-4 text-lg font-semibold">GitHub activity could not be loaded</h2>
              <p role="alert" className="muted mx-auto mt-2 max-w-lg text-sm">{state.message}</p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={refresh} className="primary-button"><RefreshCw size={14} /> Try again</button>
                <Link href="/repositories" className="secondary-button">Open Repositories</Link>
              </div>
            </motion.section>
          )}

          {state.kind === "empty" && (
            <motion.section key="empty" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="glass-panel rounded-2xl px-5 py-12 text-center sm:px-10">
              <GitBranch size={24} className="mx-auto text-indigo-200" />
              <h2 className="mt-4 text-lg font-semibold">No repositories connected yet</h2>
              <p className="muted mx-auto mt-2 max-w-md text-sm">GitHub is connected as @{state.login}, but no repositories are available through the current GitHub App installations. Install the app or select repositories to start building your recap.</p>
              <Link href="/repositories" className="primary-button mt-5">Manage repositories <ChevronRight size={15} /></Link>
            </motion.section>
          )}

          {state.kind === "ready" && <WrappedContent key="wrapped" snapshot={state.snapshot} />}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

function WrappedContent({ snapshot }: { snapshot: Snapshot }) {
  const topRepositories = useMemo(() => {
    if (!snapshot.complete) return [];
    return [...snapshot.results]
      .map((result) => ({ repo: result.repo, commits: result.weeks.reduce((sum, week) => sum + week.total, 0) }))
      .filter((item) => item.commits > 0)
      .sort((a, b) => b.commits - a.commits || a.repo.localeCompare(b.repo))
      .slice(0, 5);
  }, [snapshot]);
  const busiest = snapshot.busiestWeek;

  return (
    <motion.div className="space-y-4 sm:space-y-5" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: "easeOut" }}>
      <section className="glass-panel relative isolate overflow-hidden rounded-[26px] p-5 sm:p-7 lg:p-8">
        <div aria-hidden="true" className="pointer-events-none absolute -right-20 -top-24 -z-10 size-80 rounded-full bg-indigo-400/[.13] blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-32 left-1/3 -z-10 size-72 rounded-full bg-cyan-300/[.07] blur-3xl" />
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="eyebrow">YOUR LAST 12 WEEKS</p>
            <h2 className="mt-2 text-sm font-medium text-white/75">Total commits reported</h2>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <p className="text-5xl font-semibold leading-none tracking-[-.055em] tabular-nums sm:text-6xl" aria-label={snapshot.weekly.length ? `${formatNumber(snapshot.totalCommits)} commits${snapshot.complete ? "" : ", partial data"}` : "Commit total unavailable because no weekly buckets were returned"}>
                {snapshot.weekly.length ? <Counter value={snapshot.totalCommits} /> : "—"}
              </p>
              {!snapshot.complete && <span className="rounded-full border border-amber-200/20 bg-amber-200/[.08] px-2.5 py-1 text-[11px] font-medium text-amber-100">Partial data</span>}
            </div>
            <p className="muted mt-3 max-w-xl text-xs leading-relaxed">
              {!snapshot.weekly.length
                ? `No valid weekly buckets were returned from ${snapshot.repositories.length} connected repositories, so a commit total cannot be calculated.`
                : snapshot.complete
                  ? `Across ${snapshot.repositories.length} connected ${snapshot.repositories.length === 1 ? "repository" : "repositories"}, using weekly activity from each default branch.`
                  : `${formatNumber(snapshot.totalCommits)} commits are available from ${snapshot.results.length} of ${snapshot.repositories.length} repositories. Unavailable results are not counted as zero.`}
            </p>
          </div>
          <div className="hidden size-20 shrink-0 place-items-center rounded-[22px] border border-white/10 bg-white/[.045] sm:grid">
            <GitCommitHorizontal size={32} strokeWidth={1.25} className="text-indigo-100" />
          </div>
        </div>
        <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[.09] pt-4 text-xs text-white/55">
          <span className="inline-flex items-center gap-1.5"><CircleDot size={12} className="text-emerald-200" /> {snapshot.results.length} repositories with returned statistics</span>
          <span className="inline-flex items-center gap-1.5"><CalendarDays size={12} /> {snapshot.weekly.length} weekly buckets returned</span>
        </div>
      </section>

      <section aria-label="Contribution highlights" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <MetricCard
          label={snapshot.complete ? "Active repositories" : "Known active repos"}
          value={snapshot.weekly.length ? snapshot.activeRepositories : "—"}
          note={!snapshot.weekly.length ? "No valid weekly data available" : snapshot.complete ? "At least one reported commit" : `Among ${snapshot.results.length} successful results`}
          icon={GitBranch}
        />
        <MetricCard
          label="Busiest week"
          value={busiest ? formatWeek(busiest.week) : "—"}
          note={busiest ? `${formatNumber(busiest.total)} commits reported` : snapshot.weekly.length ? "No commits reported in returned weeks" : "No weekly data available"}
          icon={TrendingUp}
          compact
        />
        <MetricCard
          label="Active weeks"
          value={snapshot.weekly.length ? snapshot.activeWeeks : "—"}
          note={!snapshot.weekly.length ? "No valid weekly data available" : snapshot.complete ? "Weeks with at least one reported commit" : "Among successful repository results"}
          icon={CalendarDays}
        />
      </section>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(260px,.85fr)]">
        <CommitTrend weeks={snapshot.weekly} />

        <section className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5" aria-labelledby="repo-highlights-title">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <div className="grid size-8 place-items-center rounded-lg border border-white/10 bg-white/[.045]"><GitBranch size={15} className="text-indigo-200" /></div>
                <h2 id="repo-highlights-title" className="text-sm font-semibold">Repository highlights</h2>
              </div>
              <p className="muted mt-1.5 text-xs">Commit totals by repository</p>
            </div>
            {!snapshot.complete && <span className="shrink-0 rounded-full border border-amber-200/20 bg-amber-200/[.08] px-2 py-1 text-[10px] text-amber-100">Partial</span>}
          </div>

          {snapshot.complete ? (
            topRepositories.length ? (
              <div className="mt-5 space-y-4">
                {topRepositories.map((repository, index) => {
                  const maximum = topRepositories[0].commits || 1;
                  return (
                    <div key={repository.repo} className="min-w-0">
                      <div className="flex min-w-0 items-center justify-between gap-3 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="grid size-5 shrink-0 place-items-center rounded-md bg-white/[.055] text-[10px] text-white/55">{index + 1}</span>
                          <span className="truncate font-medium text-white/85" title={repository.repo}>{repository.repo}</span>
                        </div>
                        <span className="shrink-0 tabular-nums text-white/75">{formatNumber(repository.commits)}</span>
                      </div>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[.07]">
                        <motion.div
                          className="h-full rounded-full bg-gradient-to-r from-indigo-300 to-cyan-200"
                          initial={{ width: 0 }}
                          animate={{ width: `${(repository.commits / maximum) * 100}%` }}
                          transition={{ duration: 0.75, delay: index * 0.07, ease: "easeOut" }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mt-5 rounded-xl border border-dashed border-white/10 bg-white/[.02] p-4 text-center">
                <p className="text-sm font-medium">No active repositories</p>
                <p className="muted mt-1 text-xs">No commits were reported for these repositories in the available 12-week window.</p>
              </div>
            )
          ) : (
            <div className="mt-5 rounded-xl border border-amber-200/15 bg-amber-200/[.045] p-4">
              <p className="text-sm font-medium text-amber-100">Ranking temporarily hidden</p>
              <p className="muted mt-1 text-xs leading-relaxed">One or more repositories returned an error or pending statistics. A top-repository comparison would be incomplete, so it is not shown.</p>
            </div>
          )}

          <div className="mt-5 border-t border-white/[.08] pt-4">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="muted">Repository coverage</span>
              <span className="font-medium tabular-nums">{snapshot.results.length} / {snapshot.repositories.length}</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[.07]">
              <div className="h-full rounded-full bg-white/65" style={{ width: `${(snapshot.results.length / Math.max(1, snapshot.repositories.length)) * 100}%` }} />
            </div>
            <p className="muted mt-2 text-[10px]">Repositories with valid weekly statistics.</p>
          </div>
        </section>
      </div>

      {snapshot.complete && snapshot.weekly.length > 0 && snapshot.totalCommits === 0 && (
        <section className="glass-panel flex items-start gap-3 rounded-2xl p-4 sm:p-5">
          <div className="grid size-9 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[.045]"><CalendarDays size={16} className="text-indigo-200" /></div>
          <div className="min-w-0">
            <p className="text-sm font-medium">No commits were reported in this 12-week window</p>
            <p className="muted mt-1 text-xs leading-relaxed">All connected repositories returned weekly buckets with zero reported commits. This does not describe activity outside the displayed default-branch window.</p>
          </div>
        </section>
      )}

      {busiest && (
        <section className="glass-panel flex items-start gap-3 rounded-2xl p-4 sm:p-5">
          <div className="grid size-9 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[.045]"><TrendingUp size={16} className="text-emerald-200" /></div>
          <div className="min-w-0">
            <p className="text-sm font-medium">{snapshot.complete ? "Your busiest reported week" : "Busiest week in the returned data"}</p>
            <p className="muted mt-1 text-xs leading-relaxed">
              {`The week starting ${formatWeek(busiest.week, true)} had ${formatNumber(busiest.total)} reported commits.`}
              {!snapshot.complete && " This may change when unavailable repository statistics are ready."}
            </p>
          </div>
        </section>
      )}

      {snapshot.warnings.length > 0 && (
        <section className="glass-panel rounded-2xl p-4 sm:p-5" aria-labelledby="availability-title">
          <div className="flex items-center gap-2">
            <AlertCircle size={15} className="text-amber-200" />
            <h2 id="availability-title" className="text-sm font-semibold">Some repository data is unavailable</h2>
            <span className="ml-auto rounded-full bg-amber-200/[.08] px-2 py-1 text-[10px] text-amber-100">{snapshot.warnings.length} notice{snapshot.warnings.length === 1 ? "" : "s"}</span>
          </div>
          <ul className="mt-3 space-y-2">
            {snapshot.warnings.slice(0, 6).map((warning, index) => (
              <li key={`${warning.repository ?? "account"}-${index}`} className="flex min-w-0 items-start gap-2 text-xs">
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-200/80" />
                <span className="min-w-0 break-words text-white/65">{warning.repository && <span className="font-medium text-white/85">{warning.repository}: </span>}{warning.message}{warning.status ? ` (HTTP ${warning.status})` : ""}</span>
              </li>
            ))}
            {snapshot.warnings.length > 6 && <li className="muted text-xs">And {snapshot.warnings.length - 6} more notice(s).</li>}
          </ul>
          <p className="muted mt-3 text-[10px]">Missing or pending activity is not treated as zero commits. Refresh to request the latest available statistics.</p>
        </section>
      )}

      <footer className="flex items-start gap-2 px-1 pb-1 text-[11px] leading-relaxed text-white/45">
        <Clock3 size={13} className="mt-0.5 shrink-0" />
        <p>This recap uses weekly commit-activity totals returned for the default branches of connected, authorized repositories, limited to the latest 12 buckets per repository. It does not represent all branches, daily activity, coding time, or every push event. Live Agent tool events remain available on the Agent page while a run is in progress.</p>
      </footer>
    </motion.div>
  );
}
