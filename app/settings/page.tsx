import { AppearanceSettings } from "@/components/appearance-settings";
import Link from "next/link";
import { ProviderKeyForm } from "@/components/provider-key-form";
import { Github, LockKeyhole, ShieldCheck, UserRound, Settings2 } from "lucide-react";
import { PageHeading } from "@/components/page-heading";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const providers = [
  { id: "gemini", name: "Google Gemini", note: "Gemini 3.5 Flash-Lite", description: "Dokter Repo uses only gemini-3.5-flash-lite for Gemini Agent tasks. Free Tier eligibility and remaining quota depend on your Google API project." },
  { id: "openai", name: "OpenAI", note: "Native API", description: "Bring an OpenAI API key. ChatGPT subscriptions do not automatically include API credits." },
  { id: "anthropic", name: "Anthropic Claude", note: "Native API", description: "Bring an Anthropic API key. Claude app subscriptions are separate from API billing." },
  { id: "deepseek", name: "DeepSeek", note: "Native API", description: "Connect directly through the provider's native API." },
];

export default async function SettingsPage() {
  const { data: { user } } = await (await createSupabaseServerClient()).auth.getUser();
  if (!user) {
    return <section className="glass-panel rounded-[26px] p-6"><h1 className="section-title">Workspace session unavailable</h1><p className="mt-2 text-sm muted">Reload the page to create a new guest workspace.</p></section>;
  }

  const db = createSupabaseAdminClient();
  const [{ data: saved, error }, { data: github }] = await Promise.all([
    db.from("provider_credentials").select("provider,key_hint,validated_at").eq("user_id", user.id),
    db.from("github_connections").select("login").eq("user_id", user.id).maybeSingle(),
  ]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeading icon={Settings2} eyebrow="PREFERENCES" title="Settings" description="Your workspace, GitHub access, and AI provider preferences." />

      <AppearanceSettings />

      <section className="glass-panel rounded-[26px] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="grid size-10 place-items-center rounded-xl bg-white/[.07] text-white/80"><UserRound size={18} /></div>
            <div><h2 className="text-sm font-semibold">Guest workspace</h2><p className="mt-1 text-xs leading-5 muted">No email, password, or Dokter Repo account required. Your workspace has a private session ID.</p></div>
          </div>
          <span className="guest-pill"><span className="guest-dot" /> Active</span>
        </div>
        <div className="mt-5 rounded-2xl border border-white/[.07] bg-black/15 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="grid size-9 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[.055]"><Github size={17} /></div>
              <div className="min-w-0"><p className="text-xs font-medium">GitHub connection</p><p className="mt-1 truncate text-xs muted">{github?.login ? `Connected as @${github.login}` : "Not connected · repository access is unavailable"}</p></div>
            </div>
            <Link href={github?.login ? "/repositories" : "/api/github/connect"} className="secondary-button min-h-9 px-3 text-[11px]">{github?.login ? "Manage connection" : "Connect GitHub"}</Link>
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 muted">The guest session lives in this browser. On a new device, connect the same GitHub account to restore saved workspace data. GitHub reconnect restores the workspace records, not the original Supabase session; disconnecting GitHub removes that recovery link.</p>
      </section>

      <section className="glass-panel rounded-[26px] p-5 sm:p-6">
        <div className="flex items-start gap-3"><div className="grid size-10 place-items-center rounded-xl bg-emerald-200/10 text-emerald-100"><LockKeyhole size={18}/></div><div><h2 className="text-sm font-semibold">Encrypted credential vault</h2><p className="mt-1 text-xs leading-5 muted">API keys are encrypted on the server using AES-256-GCM before database storage. Plaintext keys are not returned to the browser.</p></div></div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">{[{a:"Encryption",b:"AES-256-GCM"},{a:"Endpoint policy",b:"Native provider APIs"},{a:"Model routing",b:"Manual + automatic"}].map(x=><div key={x.a} className="glass-soft rounded-2xl p-3"><p className="text-xs muted">{x.a}</p><p className="mt-1 text-xs font-medium">{x.b}</p></div>)}</div>
      </section>

      <div className="space-y-3">{providers.map(p=><ProviderKeyForm key={p.id} provider={p} saved={saved?.find(s=>s.provider===p.id)}/>)}{error&&<p role="alert" className="text-xs text-red-200">Could not load key status. Check that migration 0002 has run.</p>}</div>
      <div className="flex gap-3 rounded-2xl border border-amber-200/10 bg-amber-100/[.035] p-4 text-xs leading-5 text-amber-100/70"><ShieldCheck size={16} className="mt-0.5 shrink-0"/><p>Each key is checked with its provider before it is encrypted and stored.</p></div>
    </div>
  );
}
