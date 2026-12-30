import {
  Activity,
  ArrowUpRight,
  Bot,
  GitBranch,
  GitPullRequest,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  UserRound,
  Github,
} from "lucide-react";
import { Counter, RepoCount, Sparkline } from "@/components/widgets";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import Link from "next/link";
import { DashboardRepositories } from "@/components/dashboard-repositories";

const stats = [
  {
    label: "Connected repositories",
    value: "—",
    detail: "Live metrics not wired yet",
    icon: GitBranch,
    tone: "blue",
  },
  {
    label: "Agent sessions",
    value: "—",
    detail: "Session history is not persisted yet",
    icon: Bot,
    tone: "violet",
  },
  {
    label: "Pull requests",
    value: "—",
    detail: "Only proposals opened by this workspace are counted",
    icon: GitPullRequest,
    tone: "cyan",
  },
  {
    label: "Security status",
    value: "—",
    detail: "Repository scanning is not implemented yet",
    icon: ShieldCheck,
    tone: "green",
  },
];

const tasks: {
  title: string;
  repo: string;
  time: string;
  status: string;
  tone: string;
}[] = [];

export const dynamic = "force-dynamic";

/** Read-only history of this user's change proposals. Null means it could not be read. */
async function proposalHistory() {
  try {
    const { data: { user } } = await (await createSupabaseServerClient()).auth.getUser();
    if (!user) return null;
    const { data, error } = await createSupabaseAdminClient().from("change_proposals").select("created_at,status").eq("user_id", user.id).order("created_at", { ascending: false }).limit(1000);
    if (error || !data) return null;
    const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10));
    return {
      pullRequests: data.length < 1000 ? data.filter((r) => r.status === "pr_opened").length : null,
      points: days.map((day) => ({ label: `${day} UTC`, value: data.filter((r) => String(r.created_at).startsWith(day)).length })),
    };
  } catch {
    return null;
  }
}

export default async function DashboardPage() {
  const history = await proposalHistory();
  let githubConnected = false;
  let providerConfigured = false;
  try {
    const { data: { user } } = await (await createSupabaseServerClient()).auth.getUser();
    if (user) {
      const db = createSupabaseAdminClient();
      const [{ data: github }, { data: providers }] = await Promise.all([
        db.from("github_connections").select("login").eq("user_id", user.id).maybeSingle(),
        db.from("provider_credentials").select("provider").eq("user_id", user.id),
      ]);
      githubConnected = Boolean(github?.login);
      providerConfigured = Boolean(providers?.length);
    }
  } catch {
    // The dashboard remains usable when status metadata cannot be read.
  }
  return (
    <div className="space-y-6 sm:space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">OVERVIEW</p>
          <h1 className="page-title mt-2">
            Your codebase, in focus.
          </h1>
          <p className="mt-2 max-w-xl text-sm muted">
            Repository workspace, investigation entry point, and a clear view of what is ready to configure.
          </p>
        </div>

        <Link href={githubConnected && providerConfigured ? "/agent" : githubConnected ? "/settings" : "/repositories"} className="primary-button">
          <Sparkles size={16} />
          {githubConnected && providerConfigured ? "Open AI Agent" : githubConnected ? "Configure AI provider" : "Connect GitHub"}
          <ArrowUpRight size={15} />
        </Link>
      </div>

      <section data-spot className="hero-surface specular relative overflow-hidden rounded-[28px] p-6 sm:p-8">
        <div className="hero-orb" />

        <div className="relative z-10 max-w-2xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-indigo-200/15 bg-indigo-200/[.07] px-3 py-1.5 text-xs font-medium tracking-wide text-indigo-100/80">
            <span className="status-dot" />
            YOUR AI REPOSITORY ENGINEER
          </span>

          <h2 className="mt-5 text-3xl font-semibold leading-[1.1] tracking-[-.05em] sm:text-[40px]">
            A better way to work
            <br className="hidden sm:block" /> with your repository.
          </h2>

          <p className="mt-3 max-w-lg text-sm leading-6 text-white/45">
            Bring your own AI provider. Connect GitHub. Let the agent
            investigate first—and ask before it changes anything.
          </p>

          <div className="mt-6 flex flex-wrap gap-2">
            <Link href={githubConnected ? "/repositories" : "/api/github/connect"} className="primary-button">
              {githubConnected ? "Manage repositories" : "Connect GitHub"}
              <ArrowUpRight size={14} />
            </Link>

            <Link href="/settings" className="secondary-button">
              {providerConfigured ? "Manage AI provider" : "Configure AI provider"}
            </Link>
          </div>
        </div>

        <div className="hero-floating-card">
          <div className="flex items-center gap-2 text-xs tracking-wider text-white/40">
            <span className="status-dot" />
            AGENT STATUS
          </div>

          <p className="mt-2 text-sm font-semibold">
            {githubConnected && providerConfigured ? "Ready to investigate" : "Finish workspace setup"}
          </p>

          <p className="mt-1 text-xs text-white/35">
            {githubConnected ? "GitHub connected" : "Connect GitHub"} · {providerConfigured ? "AI provider configured" : "Add an AI provider key"}
          </p>
        </div>
      </section>

      <section className="glass-panel flex flex-col gap-4 rounded-[24px] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="flex min-w-0 items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[.055]">
            <UserRound size={18} className="text-white/75" />
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">
                You&apos;re using a guest workspace
              </h2>

              <span className="guest-pill">
                <span className="guest-dot" />
                Active
              </span>
            </div>

            <p className="mt-1 max-w-2xl text-xs leading-5 muted">
              No email or password needed. GitHub provides repository access; configure an AI provider in Settings to run investigations.
            </p>
          </div>
        </div>

        <Link
          href={githubConnected ? "/repositories" : "/api/github/connect"}
          className="secondary-button shrink-0"
        >
          <Github size={15} />
          {githubConnected ? "Manage GitHub" : "Connect GitHub"}
          <ArrowUpRight size={13} />
        </Link>
      </section>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((item) => (
          <section
            key={item.label}
            data-spot
            className="glass-panel rounded-2xl p-4 sm:p-5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs muted">{item.label}</span>
              <item.icon
                size={17}
                className={`tone-${item.tone}`}
              />
            </div>

            {item.label === "Connected repositories" ? <RepoCount /> : item.label === "Pull requests" && history?.pullRequests != null ? (
              <><p className="mt-4 text-3xl font-semibold tabular-nums"><Counter value={history.pullRequests} /></p><p className="mt-1 text-xs muted">Opened through Dokter Repo</p></>
            ) : (
              <><p className="mt-4 text-3xl font-semibold">{item.value}</p><p className="mt-1 text-xs muted">{item.detail}</p></>
            )}
          </section>
        ))}
      </div>

      <DashboardRepositories />

      <section data-spot className="glass-panel rounded-[24px] p-5 sm:p-6">
        <h2 className="section-title">Change proposals</h2>
        <p className="mt-1 text-xs muted">Prepared by the agent, per day, last 14 days</p>
        <Sparkline points={history?.points ?? []} name="change proposals" />
      </section>

      <div className="grid gap-4 xl:grid-cols-[1.25fr_.85fr]">
        <section className="glass-panel rounded-[24px] p-5 sm:p-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="section-title">Recent activity</h2>
              <p className="mt-1 text-xs muted">
                Persistent agent task history is not available yet.
              </p>
            </div>

            <Link
              href="/activity"
              className="text-xs text-indigo-200/75 hover:text-white"
            >
              View all
              <ArrowUpRight size={13} className="inline" />
            </Link>
          </div>

          {tasks.length === 0 ? <div className="mt-5 rounded-2xl border border-white/[.07] bg-white/[.025] p-4"><p className="text-xs muted">No saved task events are available in this build.</p><Link href="/agent" className="mt-3 inline-flex items-center gap-1 text-xs text-indigo-200/75 hover:text-white">Start an investigation <ArrowUpRight size={13}/></Link></div> : <div className="mt-5 space-y-3">
            {tasks.map((task) => (
              <div key={task.title} className="activity-card">
                <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-white/[.06] text-indigo-100/75">
                  <TerminalSquare size={17} />
                </div>

                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">
                    {task.title}
                  </p>

                  <p className="mt-1 truncate text-xs muted">
                    {task.repo} · {task.time}
                  </p>
                </div>

                <span className={`status-tag tag-${task.tone}`}>
                  {task.status}
                </span>
              </div>
            ))}
          </div>}
        </section>

        <section className="glass-panel rounded-[24px] p-5 sm:p-6">
          <div className="flex items-center gap-2">
            <Activity size={16} className="text-emerald-200" />
            <h2 className="section-title">Safe by design</h2>
          </div>

          <p className="mt-3 text-sm leading-6 muted">
            The agent can inspect repository content, prepare a patch, and
            show a diff. Write operations stay behind explicit user approval.
          </p>

          <div className="mt-5 space-y-3 text-xs text-white/55">
            <p className="flex items-center gap-2">
              <ShieldCheck size={14} className="text-emerald-200" />
              No silent writes to the default branch
            </p>

            <p className="flex items-center gap-2">
              <GitBranch size={14} className="text-indigo-200" />
              Work on a separate branch
            </p>

            <p className="flex items-center gap-2">
              <Bot size={14} className="text-violet-200" />
              Provider-neutral agent architecture
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
