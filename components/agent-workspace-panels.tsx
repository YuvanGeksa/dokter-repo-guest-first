"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  Activity, ArrowUpRight, CircleDot, GitCommitHorizontal, GitPullRequest,
  MessageSquareWarning, RefreshCw, ShieldCheck,
} from "lucide-react";
import { createInFlightRequestDeduper, repositoryActivityKey } from "@/lib/github/repository-activity";

type SessionEvent = { id: string; text: string; state: "done" | "active" | "failed" | "waiting" };
type Pull = { number: number; title: string; url: string; branch: string; updatedAt?: string };
type Issue = { number: number; title: string; url: string; updatedAt?: string };
type Commit = { sha: string; message: string; author: string; date: string; url: string };
type EndpointFailure = {
  kind: "authentication_required" | "permission_denied" | "repository_unavailable" | "rate_limited" | "network_error" | "error";
  status: number | null;
  message: string;
  requiredPermission: string | null;
};
type EndpointStatus = "ok" | EndpointFailure["kind"];
type Overview = {
  pullCount: number | null; issueCount: number | null; pulls: Pull[]; issues: Issue[]; commits: Commit[];
  warnings?: string[];
  endpointErrors?: { pulls: string | null; issues: string | null; commits: string | null };
  endpointStatus?: { pulls: EndpointStatus; issues: EndpointStatus; commits: EndpointStatus };
  endpointDetails?: Partial<Record<"pulls" | "issues" | "commits", EndpointFailure>>;
};

const dedupeOverviewRequest = createInFlightRequestDeduper<Overview>();

function loadOverview(repo: string, branch: string): Promise<Overview> {
  const key = repositoryActivityKey(repo, branch);
  return dedupeOverviewRequest(key, () => fetch("/api/github", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "overview", repo, branch }),
  }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Repository activity could not be loaded.");
    return data as Overview;
  }));
}

function dateLabel(value?: string) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Date unavailable" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-white/10 bg-black/10 px-3 py-5 text-center text-xs leading-5 text-slate-500">{children}</div>;
}

function CardHeading({ icon, title, count }: { icon: ReactNode; title: string; count: number | null }) {
  return <div className="mb-3 flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-sm font-semibold text-slate-100">{icon}{title}</h3><span className="rounded-full border border-white/10 bg-white/[.04] px-2 py-0.5 text-[11px] text-slate-300">{count ?? "—"}</span></div>;
}

export function AgentWorkspacePanels({ repo, branch, events }: { repo: string; branch: string; events: SessionEvent[] }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewKey, setOverviewKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [errorKey, setErrorKey] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const currentKey = repositoryActivityKey(repo, branch);
  const visibleOverview = currentKey && overviewKey === currentKey ? overview : null;
  const visibleError = currentKey && errorKey === currentKey ? error : "";

  useEffect(() => {
    if (!repo || !branch) {
      setOverview(null);
      setOverviewKey("");
      setError("");
      setErrorKey("");
      setLoading(false);
      return;
    }
    let cancelled = false;
    setOverview(null);
    setOverviewKey("");
    setLoading(true);
    setError("");
    setErrorKey("");
    loadOverview(repo, branch)
      .then((data) => {
        if (!cancelled) {
          setOverview(data);
          setOverviewKey(repositoryActivityKey(repo, branch));
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setOverview(null);
          setOverviewKey("");
          setError(reason instanceof Error ? reason.message : "Repository activity could not be loaded.");
          setErrorKey(repositoryActivityKey(repo, branch));
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [repo, branch, refreshVersion]);

  const details = visibleOverview?.endpointDetails ?? {};
  const failedEndpoints = Object.entries(details).filter((entry): entry is ["pulls" | "issues" | "commits", EndpointFailure] => Boolean(entry[1]));
  const paginationWarnings = (visibleOverview?.warnings ?? []).filter((warning) => /exact (?:issue |pull request )?count|exact total|additional pages/i.test(warning));
  const issuePermissionOnly = details.issues?.kind === "permission_denied" &&
    visibleOverview?.endpointStatus?.pulls === "ok" && visibleOverview?.endpointStatus?.commits === "ok" && failedEndpoints.length === 1;
  const activityWarning = failedEndpoints.length === 0 ? "" : issuePermissionOnly
    ? "GitHub Issues permission is unavailable. Pull Requests and Commits are still working."
    : failedEndpoints.length === 3
      ? "GitHub could not load Repository Activity. See endpoint details for the affected permissions or service errors."
      : "Some Repository Activity data is unavailable. Successful cards remain usable.";

  return <section className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div><p className="eyebrow tracking-[.16em]">REPOSITORY PULSE</p><h2 className="mt-1 text-xl font-semibold text-white">Repository activity</h2><p className="mt-1 text-xs text-slate-400">Live pull requests, issues, and commits from the selected GitHub branch.</p></div>
      {repo && branch && <div className="flex items-center gap-3">
        <button type="button" disabled={loading} onClick={() => setRefreshVersion((value) => value + 1)} className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white disabled:opacity-50"><RefreshCw size={13} className={loading ? "animate-spin" : ""}/> Refresh</button>
        <a href={`https://github.com/${repo}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-indigo-200 hover:text-white">Open on GitHub <ArrowUpRight size={13}/></a>
      </div>}
    </div>
    {!repo || !branch ? <Empty>Choose a repository and branch to load its GitHub activity.</Empty> : visibleError ? <div role="status" className="rounded-xl border border-amber-200/15 bg-amber-200/[.04] px-4 py-3 text-xs text-amber-100">{visibleError}</div> : null}
    {activityWarning ? <div role="status" className="rounded-xl border border-amber-200/15 bg-amber-200/[.04] px-4 py-3 text-xs leading-5 text-amber-100">
      <p>{activityWarning}</p>
      {failedEndpoints.length > 0 && <details className="mt-2">
        <summary className="cursor-pointer text-amber-100/80 underline decoration-amber-100/30 underline-offset-2">Technical details and required permissions</summary>
        <ul className="mt-2 space-y-2 text-[11px] leading-5 text-amber-100/75">
          {failedEndpoints.map(([name, detail]) => <li key={name} className="break-words">
            <strong>{name === "pulls" ? "Pull Requests" : name === "issues" ? "Issues" : "Commits"}</strong>
            {detail.status !== null ? ` · HTTP ${detail.status}` : ""}
            {detail.requiredPermission ? ` · Required GitHub App permission: ${detail.requiredPermission}` : ""}
            <p>{detail.message}</p>
          </li>)}
        </ul>
      </details>}
    </div> : null}
    {paginationWarnings.length > 0 ? <div role="status" className="rounded-xl border border-amber-200/15 bg-amber-200/[.04] px-4 py-3 text-xs leading-5 text-amber-100">{paginationWarnings.join(" · ")}</div> : null}
    <div className="agent-activity-grid grid min-w-0 gap-3 xl:grid-cols-3">
      <section className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5">
        <CardHeading icon={<GitPullRequest size={16} className="text-indigo-200"/>} title="Open pull requests" count={visibleOverview?.pullCount ?? null}/>
        {loading ? <div className="flex items-center gap-2 py-5 text-xs text-slate-400"><RefreshCw size={13} className="animate-spin"/>Loading from GitHub…</div> : visibleOverview?.pulls.length ? <ul className="space-y-3">{visibleOverview.pulls.map((pull) => <li key={pull.number} className="min-w-0 border-b border-white/[.06] pb-3 last:border-0 last:pb-0"><a href={pull.url} target="_blank" rel="noreferrer" className="block break-words text-[13px] font-medium leading-5 text-slate-200 hover:text-indigo-100">{pull.title}</a><div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500"><span>#{pull.number}</span><span className="max-w-full truncate rounded bg-white/[.05] px-1.5 py-0.5 font-mono">{pull.branch}</span>{pull.updatedAt && <span>{dateLabel(pull.updatedAt)}</span>}</div></li>)}</ul> : visibleOverview?.endpointErrors?.pulls ? <Empty>Pull Requests are unavailable. See endpoint details above.</Empty> : repo && branch && visibleOverview && visibleOverview.pullCount !== null ? <Empty>No open pull requests were returned by GitHub.</Empty> : visibleOverview && visibleOverview.pullCount === null ? <Empty>The exact pull request count is unavailable because GitHub returned additional pages.</Empty> : null}
      </section>
      <section className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5">
        <CardHeading icon={<MessageSquareWarning size={16} className="text-amber-200"/>} title="Open issues" count={visibleOverview?.issueCount ?? null}/>
        {loading ? <div className="flex items-center gap-2 py-5 text-xs text-slate-400"><RefreshCw size={13} className="animate-spin"/>Loading from GitHub…</div> : visibleOverview?.issues.length ? <ul className="space-y-3">{visibleOverview.issues.map((issue) => <li key={issue.number} className="min-w-0 border-b border-white/[.06] pb-3 last:border-0 last:pb-0"><a href={issue.url} target="_blank" rel="noreferrer" className="block break-words text-[13px] font-medium leading-5 text-slate-200 hover:text-indigo-100">{issue.title}</a><div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500"><span>#{issue.number}</span>{issue.updatedAt && <span>{dateLabel(issue.updatedAt)}</span>}</div></li>)}</ul> : visibleOverview?.endpointErrors?.issues ? <Empty>Issues are unavailable. See endpoint details above.</Empty> : repo && branch && visibleOverview && visibleOverview.issueCount !== null ? <Empty>No open issues were returned by GitHub.</Empty> : visibleOverview && visibleOverview.issueCount === null ? <Empty>The exact issue count is unavailable because GitHub returned additional pages.</Empty> : null}
      </section>
      <section className="glass-panel min-w-0 rounded-2xl p-4 sm:p-5">
        <CardHeading icon={<GitCommitHorizontal size={16} className="text-teal-200"/>} title="Recent commits" count={visibleOverview && visibleOverview.endpointStatus?.commits === "ok" ? visibleOverview.commits.length : null}/>
        {loading ? <div className="flex items-center gap-2 py-5 text-xs text-slate-400"><RefreshCw size={13} className="animate-spin"/>Loading from GitHub…</div> : visibleOverview?.commits.length ? <ul className="space-y-3">{visibleOverview.commits.map((commit) => <li key={commit.sha} className="min-w-0 border-b border-white/[.06] pb-3 last:border-0 last:pb-0"><a href={commit.url} target="_blank" rel="noreferrer" className="block break-words text-[13px] font-medium leading-5 text-slate-200 hover:text-indigo-100">{commit.message || "(no commit message)"}</a><div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500"><code>{commit.sha.slice(0, 7)}</code><span>{commit.author || "Unknown author"}</span><span>{dateLabel(commit.date)}</span></div></li>)}</ul> : visibleOverview?.endpointErrors?.commits ? <Empty>Recent commits are unavailable. See endpoint details above.</Empty> : visibleOverview ? <Empty>No recent commits were returned by GitHub.</Empty> : null}
      </section>
    </div>

    <section className="glass-panel rounded-2xl p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h3 className="flex items-center gap-2 text-sm font-semibold text-white"><Activity size={16} className="text-teal-200"/> AI Agent activity</h3><p className="mt-1 text-xs text-slate-400">Actual tool and proposal events from this page session only.</p></div><span className="rounded-full border border-white/10 bg-white/[.04] px-2.5 py-1 text-[11px] text-slate-400">{events.length} events</span></div>
      {events.length ? <ol className="relative ml-2 space-y-4 border-l border-white/10 pl-5">{[...events].reverse().map((event) => <li key={event.id} className="relative min-w-0"><span className="absolute -left-[27px] top-1 grid size-3 place-items-center rounded-full border border-slate-500 bg-[#121a29]">{event.state === "done" ? <ShieldCheck size={9} className="text-emerald-200"/> : event.state === "failed" ? <CircleDot size={9} className="text-rose-200"/> : event.state === "waiting" ? <CircleDot size={9} className="text-amber-200"/> : <span className="size-1.5 animate-pulse rounded-full bg-indigo-200"/>}</span><div className="flex flex-wrap items-start justify-between gap-2"><p className="min-w-0 break-words text-[13px] leading-5 text-slate-200">{event.text}</p><span className={`shrink-0 text-[10px] uppercase tracking-wide ${event.state === "done" ? "text-emerald-200" : event.state === "failed" ? "text-rose-200" : event.state === "waiting" ? "text-amber-200" : "text-indigo-200"}`}>{event.state === "waiting" ? "Waiting for approval" : event.state}</span></div></li>)}</ol> : <Empty>Agent activity will appear here after you start an investigation. Nothing is written to GitHub until you approve a proposal.</Empty>}
    </section>
  </section>;
}
