"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Eye, EyeOff, KeyRound, LoaderCircle, Save, ShieldAlert, ShieldCheck, TestTube2 } from "lucide-react";

type Provider = { id: string; name: string; note: string; description: string };
type Diagnostic = { id: string; label: string; status: "passed" | "failed" | "skipped"; detail: string };
type DiagnosticResult = { ok: boolean; model?: string; diagnostics: Diagnostic[] };

export function ProviderKeyForm({ provider, saved }: { provider: Provider; saved?: { key_hint: string; validated_at: string | null } }) {
  const router = useRouter();
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [diagnostics, setDiagnostics] = useState<DiagnosticResult | null>(null);

  async function send(method: "POST" | "DELETE") {
    setBusy(true); setMessage(""); setDiagnostics(null);
    try {
      const res = await fetch("/api/provider-keys", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: provider.id, apiKey: method === "POST" ? key : undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Request failed");
      setKey("");
      setMessage(method === "POST" ? "Key authenticated and saved. Run the connection test to check generation and tools." : "Key deleted");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {
    setBusy(true); setMessage(""); setDiagnostics(null);
    try {
      const res = await fetch("/api/provider-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "test", provider: provider.id, ...(key.trim() ? { apiKey: key.trim() } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Connection test failed");
      setDiagnostics(data as DiagnosticResult);
      setMessage(data.ok ? `Connection test passed using ${data.model}.` : "Connection test found an issue. Review each diagnostic below.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Connection test failed");
    } finally {
      setBusy(false);
    }
  }

  return <section className="glass rounded-3xl p-5">
    <div className="flex items-start justify-between gap-3">
      <div>
        <div className="flex flex-wrap items-center gap-2"><h2 className="text-sm font-semibold">{provider.name}</h2><span className="rounded-full bg-white/[.06] px-2 py-1 text-xs muted">{provider.note}</span></div>
        <p className="mt-2 max-w-xl text-xs leading-5 muted">{provider.description}</p>
      </div>
      <div className="grid size-9 place-items-center rounded-xl bg-white/[.06] text-indigo-100"><KeyRound size={17}/></div>
    </div>
    <p className="mt-2 text-xs">{!saved ? "Not configured" : saved.validated_at ? `Authentication checked ${saved.validated_at.slice(0, 10)}, key ends in ${saved.key_hint}` : "Saved, not checked"}</p>
    <div className="mt-4 flex flex-col gap-2 sm:flex-row">
      <div className="relative min-w-0 flex-1">
        <input value={key} onChange={(event) => setKey(event.target.value)} type={show ? "text" : "password"} autoComplete="off" placeholder="Paste your API key (optional when testing a saved key)" aria-label={`${provider.name} API key`} className="focus-ring w-full rounded-xl border border-white/10 bg-black/20 px-4 py-3 pr-11 text-xs outline-none placeholder:text-white/25"/>
        <button type="button" aria-label={show ? "Hide API key" : "Show API key"} onClick={() => setShow(!show)} className="absolute right-3 top-1/2 -translate-y-1/2 text-white/35">{show ? <EyeOff size={15}/> : <Eye size={15}/>}</button>
      </div>
      <button disabled={!key.trim() || busy} onClick={() => void send("POST")} className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#dce3ff] px-4 py-3 text-xs font-semibold text-[#10182b] disabled:opacity-40">{busy ? <LoaderCircle size={15} className="animate-spin"/> : <Save size={15}/>} {saved ? "Replace key" : "Save key"}</button>
      <button disabled={busy || (!saved && !key.trim())} onClick={() => void testConnection()} className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 px-4 py-3 text-xs disabled:opacity-40"><TestTube2 size={15}/> Test connection</button>
      {saved && <button disabled={busy} onClick={() => { if (window.confirm(`Delete the ${provider.name} key?`)) void send("DELETE"); }} className="rounded-xl border border-red-200/20 px-4 py-3 text-xs text-red-200">Delete key</button>}
    </div>
    {message && <p role="status" className="mt-3 text-xs text-indigo-100/80">{message}</p>}
    {diagnostics && <div className="mt-4 space-y-2 rounded-2xl border border-white/10 bg-black/15 p-3">
      <div className="flex items-center gap-2 text-xs font-semibold">{diagnostics.ok ? <ShieldCheck size={15} className="text-emerald-200"/> : <ShieldAlert size={15} className="text-amber-200"/>} {diagnostics.ok ? "All connection checks passed" : "Connection diagnostics"}{diagnostics.model ? <span className="muted font-normal">· {diagnostics.model}</span> : null}</div>
      {diagnostics.diagnostics.map((item) => <div key={item.id} className="flex items-start gap-2 text-xs">
        <span className="mt-0.5 shrink-0">{item.status === "passed" ? <CheckCircle2 size={13} className="text-emerald-200"/> : item.status === "failed" ? <ShieldAlert size={13} className="text-red-200"/> : <span className="muted">–</span>}</span>
        <div className="min-w-0"><p className="font-medium">{item.label}</p><p className="mt-0.5 leading-5 muted">{item.detail}</p></div>
      </div>)}
    </div>}
  </section>;
}
