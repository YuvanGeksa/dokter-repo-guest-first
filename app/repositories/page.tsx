"use client";
import { motion, MotionConfig } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { GitBranch, LockKeyhole, Globe } from "lucide-react";
import {
  RepositoryActivitySparkline,
  RepositoryKpis,
  type RepositoryActivityWeek,
} from "@/components/repository-analytics";
import { PageHeading } from "@/components/page-heading";
import { snapshotAccountRepositories } from "@/lib/github/repository-activity";

type Repo = { name: string; private: boolean; branch: string; description: string | null; language: string | null; pushedAt: string | null };
type Installation = { id: number; accountLogin: string | null; accountType: string | null; repositorySelection: "all" | "selected" | "unknown"; settingsUrl: string | null; repositoryCount: number; permissions: Record<string, string> };
type Branch = { name: string; sha: string };
type Entry = { path: string; type: string; sha: string; size?: number };
type Commit = { sha: string; message: string; author?: string; date?: string };

export default function RepositoriesPage() {
  const [account, setAccount] = useState<{ login: string; repos: Repo[]; installUrl: string | null; truncated: boolean; installationCount: number; installations: Installation[] }>();
  const [repo, setRepo] = useState(""); const [branches, setBranches] = useState<Branch[]>([]); const [sha, setSha] = useState("");
  const [tree, setTree] = useState<Entry[]>([]); const [dir, setDir] = useState(""); const [file, setFile] = useState<{ path: string; content: string }>();
  const [commits, setCommits] = useState<Commit[]>(); const [error, setError] = useState(""); const [busy, setBusy] = useState(true);
  const latest = useRef(0);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [activity, setActivity] = useState<Record<string, RepositoryActivityWeek[]>>({});
  const [activityWarnings, setActivityWarnings] = useState<string[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const kpiAnimationHasRun = useRef(false);

  // Only the newest request may update the screen, so a slow reply can't show another repository's data.
  async function call<T>(body: object, done: (data: T) => void) {
    const id = ++latest.current;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/github", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Request failed");
      if (id === latest.current) done(data);
    } catch (e) { if (id === latest.current) setError(e instanceof Error ? e.message : "Request failed"); }
    finally { if (id === latest.current) setBusy(false); }
  }
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("error");
    if (!code) return;
    const messages: Record<string, string> = {
      config: "GitHub OAuth is not configured on this deployment. Check SETUP_GITHUB.md.",
      state: "The GitHub connection expired or could not be verified. Try connecting again.",
      token: "GitHub did not return an access token. Please try again.",
      identity: "Dokter Repo could not verify the GitHub account identity.",
      account: "This workspace is already linked to a different GitHub account. Disconnect it before switching accounts.",
      failed: "GitHub could not be connected or the workspace could not be restored. Check migration 0005 and try again.",
    };
    setNotice(messages[code] ?? `GitHub connection failed (${code}). Check SETUP_GITHUB.md and try again.`);
  }, []);
  useEffect(() => {
    call<NonNullable<typeof account>>({ op: "repos" }, (data) => {
      setActivityLoading(data.repos.length > 0);
      setAccount(data);
    });
  }, []);

  useEffect(() => {
    // Capture a standalone typed repository snapshot for this effect run. The
    // async closure never re-reads optional account state after it has started.
    const repositorySnapshot = snapshotAccountRepositories(account) ?? [];
    const controller = new AbortController();
    let current = true;
    setActivity({});
    setActivityWarnings([]);
    setActivityLoading(repositorySnapshot.length > 0);

    async function loadActivity() {
      try {
        // Chunk large workspaces to keep request bodies bounded. Each server
        // request fetches weekly GitHub statistics with bounded concurrency.
        for (let offset = 0; offset < repositorySnapshot.length; offset += 100) {
          const repositories = repositorySnapshot.slice(offset, offset + 100).map((item) => item.name);
          const response = await fetch("/api/github", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ op: "activity", repositories }),
            signal: controller.signal,
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || "Could not load repository activity");
          if (!current) return;
          if (!Array.isArray(data.activities)) throw new Error("GitHub returned an invalid repository activity response.");
          const next: Record<string, RepositoryActivityWeek[]> = {};
          const warnings: string[] = [];
          for (const item of data.activities as Array<{ repo?: unknown; weeks?: unknown; error?: { status?: unknown; message?: unknown } }>) {
            if (typeof item?.repo !== "string" || !Array.isArray(item.weeks)) {
              warnings.push("GitHub returned incomplete repository activity data.");
              continue;
            }
            if (item.error && typeof item.error.message === "string") {
              const status = typeof item.error.status === "number" ? ` (HTTP ${item.error.status})` : "";
              warnings.push(`${item.repo}: ${item.error.message}${status}`);
              continue;
            }
            const validWeeks = item.weeks.every((week) => week && typeof week === "object" &&
              typeof week.week === "string" && Number.isFinite(Date.parse(week.week)) &&
              typeof week.total === "number" && Number.isSafeInteger(week.total) && week.total >= 0);
            if (!validWeeks) {
              warnings.push(`${item.repo}: GitHub returned invalid commit activity data.`);
              continue;
            }
            next[item.repo] = item.weeks as RepositoryActivityWeek[];
          }
          setActivity((previous) => ({ ...previous, ...next }));
          if (warnings.length) setActivityWarnings((previous) => [...new Set([...previous, ...warnings])].slice(0, 8));
        }
      } catch (error) {
        // The list and its GitHub-derived KPIs remain useful when statistics
        // fail, but keep an explicit warning instead of implying zero commits.
        if (current && !controller.signal.aborted) {
          const message = error instanceof Error ? error.message : "Could not load repository activity.";
          setActivityWarnings((previous) => [...new Set([...previous, message])].slice(0, 8));
        }
      } finally {
        if (current) setActivityLoading(false);
      }
    }

    if (repositorySnapshot.length > 0) void loadActivity();
    else setActivityLoading(false);
    return () => {
      current = false;
      controller.abort();
    };
  }, [account]);

  function openRef(name: string, next: string) {
    setSha(next); setDir(""); setFile(undefined); setCommits(undefined); setTree([]);
    call<{ tree: Entry[]; truncated: boolean }>({ op: "tree", repo: name, sha: next }, (d) => { setTree(d.tree); if (d.truncated) setError("Large repository: the file list is incomplete."); });
  }
  function openRepo(name: string) {
    setRepo(name); setBranches([]); setTree([]); setSha(""); setFile(undefined); setCommits(undefined);
    if (name) call<{ branches: Branch[] }>({ op: "branches", repo: name }, (d) => {
      setBranches(d.branches);
      const start = d.branches.find((b) => b.name === account?.repos.find((r) => r.name === name)?.branch) ?? d.branches[0];
      if (start) openRef(name, start.sha); else setError("This repository has no branches yet.");
    });
  }
  const meta = account?.repos.find((r) => r.name === repo);
  const entries = tree.filter((e) => e.path.startsWith(dir) && !e.path.slice(dir.length).includes("/"))
    .sort((a, b) => Number(b.type === "tree") - Number(a.type === "tree") || a.path.localeCompare(b.path));

  const shown = account?.repos.filter((r) => r.name.toLowerCase().includes(query.trim().toLowerCase())) ?? [];

  return <div className="max-w-4xl space-y-4">
    <PageHeading
      icon={GitBranch}
      eyebrow={repo ? "REPOSITORY EXPLORER" : "GITHUB WORKSPACE"}
      title={repo || "Repositories"}
      description={repo ? meta?.description : account ? `${account.login} · ${account.repos.length} repositories${account.truncated ? " (first 100 per installation)" : ""}` : "Connect GitHub to browse repositories authorized for this workspace."}
    />
    <div className="flex flex-wrap gap-2">
      {repo && <button className="secondary-button" onClick={() => { latest.current++; setBusy(false); setError(""); openRepo(""); }}>All repositories</button>}
      {!repo && <a className={account ? "secondary-button" : "primary-button"} href="/api/github/connect">{account ? "Reconnect GitHub" : "Connect GitHub"}</a>}
      {!repo && account && account.installations.length === 0 && account.installUrl && <a className="secondary-button" href={account.installUrl}>Install GitHub App</a>}
      {!repo && account && <button className="secondary-button" onClick={() => {
        setActivity({});
        setActivityWarnings([]);
        setActivityLoading(account.repos.length > 0);
        call<NonNullable<typeof account>>({ op: "repos" }, setAccount);
      }}>Refresh list</button>}
      {!repo && account && <button className="secondary-button" onClick={() => call({ op: "disconnect" }, () => { setAccount(undefined); openRepo(""); })}>Disconnect</button>}
    </div>
    {notice && <p role="alert" className="text-red-300">{notice}</p>}
    {error && <p role="alert" className="text-red-300">{error}</p>}
    {busy && <p role="status" className="muted motion-safe:animate-pulse">Loading…</p>}

    {!account && !busy && <p className="muted">Connect GitHub to see your repositories.</p>}

    {!repo && account && account.installations.length > 0 && <section className="glass-panel space-y-3 rounded-xl p-4">
      <div>
        <h2 className="font-medium">GitHub App installations</h2>
        <p className="muted text-xs">These are the installations visible to {account.login} through the connected GitHub account.</p>
      </div>
      <ul className="space-y-3">
        {account.installations.map((installation) => <li key={installation.id} className="flex flex-wrap items-start justify-between gap-3 border-t border-[var(--edge)] pt-3">
          <div className="min-w-0">
            <p className="break-words text-sm font-medium">{installation.accountLogin ?? "Unknown GitHub account"}</p>
            <p className="muted text-xs">{installation.accountType ?? "Account"} · {installation.repositorySelection === "all" ? "All repositories" : installation.repositorySelection === "selected" ? "Selected repositories" : "Repository selection unknown"} · {installation.repositoryCount} visible repositories</p>
            {Object.keys(installation.permissions).length > 0 && <p className="muted mt-1 text-xs">Permissions: {Object.entries(installation.permissions).map(([key, value]) => `${key}: ${value}`).join(", ")}</p>}
          </div>
          {installation.settingsUrl && <a className="secondary-button shrink-0" href={installation.settingsUrl} target="_blank" rel="noreferrer">Configure on GitHub</a>}
        </li>)}
      </ul>
    </section>}

    {!repo && account && <>
      <input type="search" aria-label="Filter repositories" placeholder="Filter by name" value={query} onChange={(e) => setQuery(e.target.value)} className="field" />
      <RepositoryKpis
        repositories={account.repos}
        alreadyAnimated={kpiAnimationHasRun.current}
        onAnimationStart={() => { kpiAnimationHasRun.current = true; }}
      />
      {activityWarnings.length > 0 && (
        <div role="status" className="glass-soft rounded-xl px-3 py-2.5 text-xs leading-5 text-amber-100/85">
          <p className="font-medium">Some weekly commit activity is unavailable.</p>
          <p className="mt-1 text-amber-100/65">Repository details remain available; missing statistics are not counted as zero.</p>
          <ul className="mt-2 space-y-1">
            {activityWarnings.slice(0, 3).map((warning) => <li key={warning} className="break-words">{warning}</li>)}
          </ul>
        </div>
      )}
      <MotionConfig reducedMotion="user">
      <ul className="repo-list">
        {shown.map((r, index) => <motion.li key={r.name} initial={{ opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.24, delay: Math.min(index * 0.025, 0.16) }}>
          <article className="repo-card glass-panel group">
            <button type="button" className="repo-card-main" onClick={() => openRepo(r.name)} aria-label={`Open ${r.name}`}>
              <span className="repo-icon-tile glass-soft" aria-hidden="true"><GitBranch size={17} /></span>
              <span className="repo-card-copy">
                <span className="repo-card-name">{r.name}</span>
                {r.description && <span className="repo-card-description">{r.description}</span>}
                <span className="repo-meta-list">
                  <span className="repo-meta-chip"><span aria-hidden="true">{r.private ? <LockKeyhole size={11} /> : <Globe size={11} />}</span>{r.private ? "Private" : "Public"}</span>
                  {r.language && <span className="repo-meta-chip">{r.language}</span>}
                  <span className="repo-meta-chip repo-branch-chip"><GitBranch size={11} aria-hidden="true" />Default · {r.branch}</span>
                </span>
              </span>
            </button>
            <div className="repo-analytics-capsule glass-soft" role="group" aria-label={`Weekly commit activity for ${r.name}`}>
              <div className="repo-analytics-heading"><span>COMMIT ACTIVITY</span><span>12 WEEKS</span></div>
              <RepositoryActivitySparkline activity={activity[r.name]} loading={activityLoading && !activity[r.name]} />
              <div className="repo-analytics-range"><span>Older</span><span>Recent</span></div>
            </div>
          </article>
        </motion.li>)}
      </ul>
      </MotionConfig>
      {shown.length === 0 && <p className="muted">{query
        ? "No repository matches that name."
        : account.installationCount === 0
          ? "No GitHub App installation is visible to this account yet. Install the App, then refresh this list."
          : `GitHub found ${account.installationCount} App installation(s), but this connected account can access 0 repositories through them. Review the installation account, repository selection, and permissions above.`}</p>}
    </>}

    {repo && <>
      {meta?.description && <p className="muted">{meta.description}</p>}
      {branches.length > 0 && <select aria-label="Branch" value={sha} onChange={(e) => openRef(repo, e.target.value)} className="field font-mono">
        {branches.map((b) => <option key={b.name} value={b.sha}>{b.name}</option>)}
      </select>}
    </>}
    {sha && <section className="glass-panel overflow-hidden rounded-xl">
      <div className="flex border-b border-[var(--edge)]">
        <MotionConfig reducedMotion="user">{["Files", "Commits"].map((tab) => { const on = (tab === "Commits") === Boolean(commits); return <button key={tab} aria-pressed={on} className={`min-h-11 relative isolate flex-1 px-4 ${on ? "font-medium" : "muted"}`} onClick={() => {
          if (tab === "Commits") call<{ commits: Commit[] }>({ op: "commits", repo, sha }, (d) => setCommits(d.commits));
          else { setCommits(undefined); setFile(undefined); }
        }}>{on && <motion.span layoutId="repo-tab" className="nav-active absolute inset-1 -z-10 rounded-lg" />}{tab}</button>; })}</MotionConfig>
      </div>
      {commits ? commits.map((c) => <div key={c.sha} className="row"><p className="break-words">{c.message}</p><p className="muted font-mono text-xs">{c.sha.slice(0, 7)}  {c.author}  {c.date?.slice(0, 10)}</p></div>)
      : file ? <><button className="row" onClick={() => setFile(undefined)}>Back to {dir || "root"}</button><p className="muted row font-mono text-xs">{file.path}</p><pre className="max-h-[60vh] overflow-auto p-3 font-mono text-xs leading-5">{file.content}</pre></>
      : <>{dir && <button className="row" onClick={() => setDir(dir.replace(/[^/]+\/$/, ""))}>Up one folder</button>}
        {entries.map((e) => <button key={e.path} className="row font-mono text-[13px]" onClick={() => {
          if (e.type === "tree") setDir(`${e.path}/`);
          else if (e.type === "blob") call<{ content: string }>({ op: "blob", repo, sha: e.sha }, (d) => setFile({ path: e.path, content: d.content }));
        }}>{e.path.slice(dir.length)}{e.type === "tree" ? "/" : ""}</button>)}</>}
    </section>}
  </div>;
}
