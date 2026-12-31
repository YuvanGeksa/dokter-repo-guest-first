"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  Activity, ArrowUpRight, CircleDot, GitCommitHorizontal, GitPullRequest,
  MessageSquareWarning, RefreshCw, ShieldCheck,
} from "lucide-react";

type SessionEvent = { id: string; text: string; state: "done" | "active" | "failed" | "waiting" };
type Pull = { number: number; title: string; url: string; branch: string; updatedAt?: string };
type Issue = { number: number; title: string; url: string; updatedAt?: string };
type Commit = { sha: string; message: string; author: string; date: string; url: string };
type Overview = {
  pullCount: number | null; issueCount: number | null; pulls: Pull[]; issues: Issue[]; commits: Commit[];
  warnings?: string[];
  endpointStatus?: { pulls: "ok" | "error"; issues: "ok" | "error"; commits: "ok" | "error"; pullCount: "ok" | "error"; issueCount: "ok" | "error" };
};

function dateLabel(value?: string) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Date unavailable" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Empty({ children }: { children: string }) {
  return <div className="rounded-xl border border-dashed border-white/10 bg-black/10 px-3 py-5 text-center text-xs leading-5 text-slate-500">{children}</div>;
}

function CardHeading({ icon, title, count }: { icon: ReactNode; title: string; count: number | null }) {
  return <div className="mb-3 flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-sm font-semibold text-slate-100">{icon}{title}</h3><span className="rounded-full border border-white/10 bg-white/[.04] px-2 py-0.5 text-[11px] text-slate-300">{count ?? "—"}</span></div>;
}

export function AgentWorkspacePanels({ repo, branch, events }: { repo: string; branch: string; events: SessionEvent[] }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    if (!repo || !branch) {
      setOverview(null);
      setError("");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    fetch("/api/github", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "overview", repo, branch }),
    }).then(async (response) => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Repository activity could not be loaded.");
      if (!cancelled) setOverview(data as Overview);
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "Repository activity could not be loaded.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [repo, branch, refreshVersion]);

  return <section className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div><p className="eyebrow tracking-[.16em]">REPOSITORY PULSE</p><h2 className="mt-1 text-xl font-semibold text-white">Repository activity</h2><p className="mt-1 text-xs text-slate-400">Live pull requests, issues, and commits from the selected GitHub branch.</p></div>
      {repo && branch && <div className="flex items-center gap-3">
        <button type="button" disabled={loading} onClick={() => setRefreshVersion((value) => value + 1)} className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white disabled:opacity-50"><RefreshCw size={13} className={loading ? "animate-spin" : ""}/> Refresh</button>
        <a href={`https://github.com/${repo}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-indigo-200 hover:text-white">Open on GitHub <ArrowUpRight size={13}/></a>
      </div>}
    </div>
    {!repo || !branch ? <Empty>Choose a repository and branch to load its GitHub activity.</Empty> : error ? <div role="status" className="rounded-xl border border-amber-200/15 bg-amber-200/[.04] px-4 py-3 text-xs text-amber-100">{error}</div> : null}
    {overview?.warnings?.length ? <div role="status" className="rounded-xl border border-amber-200/15 bg-amber-200/[.04] px-4 py-3 text-xs leading-5 text-amber-100">Some GitHub endpoints failed. Successful cards remain available; inspect the endpoint details: {overview.warnings.join(" · ")}</div> : null}
    <div className="agent-activity-grid grid min-w-0 gap-3 xl:grid-cols-3">
      <section className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5">
        <CardHeading icon={<GitPullRequest size={16} className="text-indigo-200"/>} title="Open pull requests" count={overview?.pullCount ?? null}/>
        {loading ? <div className="flex items-center gap-2 py-5 text-xs text-slate-400"><RefreshCw size={13} className="animate-spin"/>Loading from GitHub…</div> : overview?.pulls.length ? <ul className="space-y-3">{overview.pulls.map((pull) => <li key={pull.number} className="min-w-0 border-b border-white/[.06] pb-3 last:border-0 last:pb-0"><a href={pull.url} target="_blank" rel="noreferrer" className="block break-words text-[13px] font-medium leading-5 text-slate-200 hover:text-indigo-100">{pull.title}</a><div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500"><span>#{pull.number}</span><span className="max-w-full truncate rounded bg-white/[.05] px-1.5 py-0.5 font-mono">{pull.branch}</span>{pull.updatedAt && <span>{dateLabel(pull.updatedAt)}</span>}</div></li>)}</ul> : overview?.warnings?.some((warning) => warning.startsWith("Pull requests:")) ? <Empty>Pull request details are not available. Check the GitHub App permission shown above.</Empty> : repo && branch && overview && overview.pullCount !== null ? <Empty>No open pull requests were returned by GitHub.</Empty> : overview && overview.pullCount === null ? <Empty>Pull request access is not available. Check the GitHub App permission shown above.</Empty> : null}
      </section>
      <section className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5">
        <CardHeading icon={<MessageSquareWarning size={16} className="text-amber-200"/>} title="Open issues" count={overview?.issueCount ?? null}/>
        {loading ? <div className="flex items-center gap-2 py-5 text-xs text-slate-400"><RefreshCw size={13} className="animate-spin"/>Loading from GitHub…</div> : overview?.issues.length ? <ul className="space-y-3">{overview.issues.map((issue) => <li key={issue.number} className="min-w-0 border-b border-white/[.06] pb-3 last:border-0 last:pb-0"><a href={issue.url} target="_blank" rel="noreferrer" className="block break-words text-[13px] font-medium leading-5 text-slate-200 hover:text-indigo-100">{issue.title}</a><div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500"><span>#{issue.number}</span>{issue.updatedAt && <span>{dateLabel(issue.updatedAt)}</span>}</div></li>)}</ul> : overview?.warnings?.some((warning) => warning.startsWith("Issues:")) ? <Empty>Issue details are not available. Check the GitHub App permission shown above.</Empty> : repo && branch && overview && overview.issueCount !== null ? <Empty>No open issues were returned by GitHub.</Empty> : overview && overview.issueCount === null ? <Empty>Issue access is not available. Check the GitHub App permission shown above.</Empty> : null}
      </section>
      <section className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5">
        <CardHeading icon={<GitCommitHorizontal size={16} className="text-teal-200"/>} title="Recent commits" count={overview && overview.endpointStatus?.commits !== "error" ? overview.commits.length : null}/>
        {loading ? <div className="flex items-center gap-2 py-5 text-xs text-slate-400"><RefreshCw size={13} className="animate-spin"/>Loading from GitHub…</div> : overview?.commits.length ? <ul className="space-y-3">{overview.commits.map((commit) => <li key={commit.sha} className="min-w-0 border-b border-white/[.06] pb-3 last:border-0 last:pb-0"><a href={commit.url} target="_blank" rel="noreferrer" className="block break-words text-[13px] font-medium leading-5 text-slate-200 hover:text-indigo-100">{commit.message || "(no commit message)"}</a><div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500"><code>{commit.sha.slice(0, 7)}</code><span>{commit.author || "Unknown author"}</span><span>{dateLabel(commit.date)}</span></div></li>)}</ul> : overview && overview.warnings?.some((warning) => warning.startsWith("Commits:")) ? <Empty>Commit access is not available. Check the GitHub App permission shown above.</Empty> : overview ? <Empty>No recent commits were returned by GitHub.</Empty> : null}
      </section>
    </div>

    <section className="glass-panel rounded-2xl p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h3 className="flex items-center gap-2 text-sm font-semibold text-white"><Activity size={16} className="text-teal-200"/> AI Agent activity</h3><p className="mt-1 text-xs text-slate-400">Actual tool and proposal events from this page session only.</p></div><span className="rounded-full border border-white/10 bg-white/[.04] px-2.5 py-1 text-[11px] text-slate-400">{events.length} events</span></div>
      {events.length ? <ol className="relative ml-2 space-y-4 border-l border-white/10 pl-5">{[...events].reverse().map((event) => <li key={event.id} className="relative min-w-0"><span className="absolute -left-[27px] top-1 grid size-3 place-items-center rounded-full border border-slate-500 bg-[#121a29]">{event.state === "done" ? <ShieldCheck size={9} className="text-emerald-200"/> : event.state === "failed" ? <CircleDot size={9} className="text-rose-200"/> : event.state === "waiting" ? <CircleDot size={9} className="text-amber-200"/> : <span className="size-1.5 animate-pulse rounded-full bg-indigo-200"/>}</span><div className="flex flex-wrap items-start justify-between gap-2"><p className="min-w-0 break-words text-[13px] leading-5 text-slate-200">{event.text}</p><span className={`shrink-0 text-[10px] uppercase tracking-wide ${event.state === "done" ? "text-emerald-200" : event.state === "failed" ? "text-rose-200" : event.state === "waiting" ? "text-amber-200" : "text-indigo-200"}`}>{event.state === "waiting" ? "Waiting for approval" : event.state}</span></div></li>)}</ol> : <Empty>Agent activity will appear here after you start an investigation. Nothing is written to GitHub until you approve a proposal.</Empty>}
    </section>
  </section>;
}
