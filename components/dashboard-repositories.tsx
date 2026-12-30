"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, GitBranch, Github, RefreshCw } from "lucide-react";

type Repo = { name: string; branch: string; private: boolean; language: string | null; description: string | null };

export function DashboardRepositories() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "disconnected" | "error">("loading");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    fetch("/api/github", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "repos" }) })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!active) return;
        if (res.ok && Array.isArray(data.repos)) { setRepos(data.repos); setState("ready"); }
        else setState(res.status === 409 ? "disconnected" : "error");
      })
      .catch(() => { if (active) setState("error"); });
    return () => { active = false; };
  }, [refresh]);

  return <section className="glass-panel rounded-[24px] p-5 sm:p-6">
    <div className="flex items-center justify-between gap-3"><div><h2 className="section-title">Your repositories</h2><p className="mt-1 text-xs muted">GitHub repositories available to this workspace</p></div><button type="button" onClick={() => { setState("loading"); setRefresh((v) => v + 1); }} aria-label="Refresh repositories" className="topbar-icon"><RefreshCw size={14}/></button></div>
    {state === "loading" && <p role="status" className="mt-5 text-xs muted">Loading repositories from GitHub…</p>}
    {state === "disconnected" && <div className="mt-5"><p className="text-sm">GitHub belum terhubung.</p><p className="mt-1 text-xs muted">Hubungkan akun untuk melihat repository dan memulai investigasi.</p><Link href="/repositories" className="secondary-button mt-3"> <Github size={14}/> Connect GitHub <ArrowUpRight size={13}/></Link></div>}
    {state === "error" && <div className="mt-5"><p className="text-sm">Repository belum dapat dimuat.</p><p className="mt-1 text-xs muted">Periksa koneksi atau izin GitHub, lalu coba refresh.</p></div>}
    {state === "ready" && repos.length === 0 && <div className="mt-5"><p className="text-sm">No repositories available.</p><p className="mt-1 text-xs muted">Install or update the Dokter Repo GitHub App permissions.</p><Link href="/repositories" className="secondary-button mt-3">Manage GitHub access <ArrowUpRight size={13}/></Link></div>}
    {state === "ready" && repos.length > 0 && <div className="mt-4 divide-y divide-white/[.07]">{repos.slice(0, 6).map((repo) => <Link key={repo.name} href={`/agent?repo=${encodeURIComponent(repo.name)}`} className="flex items-center gap-3 py-3 transition hover:bg-white/[.025]"><div className="grid size-9 shrink-0 place-items-center rounded-xl bg-white/[.055]"><GitBranch size={16}/></div><div className="min-w-0 flex-1"><p className="truncate text-xs font-medium">{repo.name}</p><p className="mt-1 truncate text-[11px] muted">{repo.description || repo.language || "Repository"} · {repo.branch}</p></div><span className="text-[10px] muted">{repo.private ? "Private" : "Public"}</span><ArrowUpRight size={13} className="shrink-0 muted"/></Link>)}</div>}
    {state === "ready" && repos.length > 6 && <Link href="/repositories" className="mt-3 inline-flex items-center gap-1 text-xs text-indigo-200/75 hover:text-white">View all {repos.length} repositories <ArrowUpRight size={13}/></Link>}
  </section>;
}
