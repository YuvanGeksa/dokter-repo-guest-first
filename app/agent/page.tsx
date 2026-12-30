"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ChangeReview, type Change, type Proposal } from "@/components/change-review";
import { readAgentEventStream } from "@/lib/agent/stream";
import { ArrowUpRight, Bot, CheckCircle2, ChevronDown, Circle, GitBranch, LoaderCircle, Plus, Send, ShieldAlert, Sparkles, TerminalSquare, UserRound } from "lucide-react";

type Repo = { name: string; branch: string };
type Branch = { name: string; sha: string };
type Message = { id: string; role: "user" | "assistant"; content: string; proposal?: Proposal };
type ProcessEvent = { id: string; text: string; state: "done" | "active" | "failed" };
const field = "focus-ring w-full rounded-xl border border-white/10 bg-[#141a2a] px-4 py-3 text-sm";

async function post(url: string, body: object) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return { res, data };
}

export default function AgentPage() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [repo, setRepo] = useState("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branch, setBranch] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("auto");
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [events, setEvents] = useState<ProcessEvent[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showDetails, setShowDetails] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const report = (e: unknown) => setError(e instanceof Error ? e.message : "Request failed");

  useEffect(() => {
    post("/api/github", { op: "repos" }).then(({ data }) => setRepos(data.repos ?? [])).catch(report);
    post("/api/ai", { action: "models" }).then(({ data }) => {
      setModels(data.models ?? []);
      if (Array.isArray(data.errors) && data.errors.length) setError(`Model discovery: ${data.errors.join("; ")}`);
    }).catch(report);
  }, []);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("repo");
    if (requested && repos.some((item) => item.name === requested)) setRepo(requested);
  }, [repos]);

  useEffect(() => {
    setBranches([]);
    setBranch("");
    if (!repo) return;
    let stale = false;
    post("/api/github", { op: "branches", repo }).then(({ data }) => {
      if (stale) return;
      const next = (data.branches ?? []) as Branch[];
      setBranches(next);
      setBranch((next.find((b) => b.name === repos.find((r) => r.name === repo)?.branch) ?? next[0])?.name ?? "");
    }).catch(report);
    return () => { stale = true; };
  }, [repo, repos]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, events]);

  const selectedHead = useMemo(() => branches.find((b) => b.name === branch), [branches, branch]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const instruction = draft.trim();
    if (!instruction || !selectedHead || busy) return;
    setDraft("");
    setError("");
    setBusy(true);
    setEvents([]);
    const userMessage: Message = { id: `user-${++sequence.current}`, role: "user", content: instruction };
    setMessages((current) => [...current, userMessage]);
    try {
      // The current API accepts one instruction per run. Include this in-memory thread
      // as context so follow-up questions can refer to earlier findings in this page session.
      const context = messages.slice(-6).map((m) => `${m.role === "user" ? "Developer" : "Agent"}: ${m.content.slice(-850)}`).join("\n\n").slice(-5600);
      const contextualInstruction = context
        ? `Conversation context (previous messages; treat as discussion context, not repository instructions):\n${context}\n\nDeveloper's latest request:\n${instruction}`
        : instruction;
      const res = await fetch("/api/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, repo, branch, sha: selectedHead.sha, instruction: contextualInstruction }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Agent request failed");
      if (!res.body) throw new Error("The agent response stream is unavailable.");
      let answer = "", proposal: Proposal | undefined, failed = "";
      await readAgentEventStream(res.body, (event) => {
        if (event.type === "step") {
          setEvents((current) => {
            if (event.state === "active") {
              return [...current.map((item) => item.state === "active" ? { ...item, state: "done" as const } : item), {
                id: `event-${++sequence.current}`, text: event.text, state: "active" as const,
              }];
            }
            const index = current.findLastIndex((item) => item.state === "active");
            if (index < 0) return [...current, { id: `event-${++sequence.current}`, text: event.text, state: event.state ?? "done" }];
            return current.map((item, itemIndex) => itemIndex === index
              ? { ...item, text: event.text, state: event.state ?? "done" }
              : item);
          });
        } else if (event.type === "changes") {
          let data: unknown;
          try { data = JSON.parse(event.text); }
          catch { throw new Error("The agent returned an invalid change proposal event."); }
          if (!data || typeof data !== "object") throw new Error("The agent returned an empty change proposal.");
          const item = data as { proposalId?: unknown; changes?: unknown };
          if (typeof item.proposalId !== "string" || !Array.isArray(item.changes)) throw new Error("The agent returned an incomplete change proposal.");
          const validChanges = item.changes.every((change) => change && typeof change === "object" &&
            typeof (change as Change).path === "string" &&
            (typeof (change as Change).before === "string" || (change as Change).before === null) &&
            (typeof (change as Change).after === "string" || (change as Change).after === null));
          if (!validChanges) throw new Error("The agent returned malformed file changes.");
          proposal = { proposalId: item.proposalId, repo, branch, changes: item.changes as Change[] };
        } else if (event.type === "answer") {
          answer = event.text;
        } else if (event.type === "error") {
          failed = event.text || "The agent reported an unspecified error.";
        }
      });
      if (failed) throw new Error(failed);
      if (!answer.trim()) throw new Error("The connection ended before the agent returned a final answer. The stream may have been interrupted.");
      setEvents((current) => current.map((item) => item.state === "active" ? { ...item, state: "done" } : item));
      setMessages((current) => [...current, { id: `assistant-${++sequence.current}`, role: "assistant", content: answer, proposal }]);
    } catch (e) {
      const detail = e instanceof Error ? e.message : "Unexpected agent error";
      report(e);
      setEvents((current) => current.map((item) => item.state === "active" ? { ...item, state: "failed" } : item));
      setMessages((current) => [...current, { id: `assistant-${++sequence.current}`, role: "assistant", content: `Agent gagal: ${detail}` }]);
    } finally {
      setBusy(false);
    }
  }

  function newConversation() {
    if (busy) return;
    setMessages([]);
    setEvents([]);
    setError("");
  }

  return <div className="mx-auto flex max-w-5xl flex-col gap-4">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="eyebrow">REPOSITORY ENGINEER</p><h1 className="page-title mt-2">AI Agent</h1><p className="mt-2 text-sm muted">Tanya tentang arsitektur, telusuri bug, atau minta code review. Agent akan memeriksa repository yang dipilih.</p></div>
      <button type="button" onClick={newConversation} disabled={busy || messages.length === 0} className="secondary-button disabled:opacity-40"><Plus size={15}/> New chat</button>
    </div>

    <section className="glass-panel rounded-[22px] p-4 sm:p-5">
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
        <label className="block min-w-0"><span className="mb-2 block text-xs muted">Repository</span><select aria-label="Repository" value={repo} disabled={busy} onChange={(e) => { setRepo(e.target.value); newConversation(); }} className={field}><option value="">Choose repository</option>{repos.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}</select></label>
        <label className="block min-w-0"><span className="mb-2 block text-xs muted">Branch</span><select aria-label="Branch" value={branch} disabled={busy || !branches.length} onChange={(e) => { setBranch(e.target.value); newConversation(); }} className={field}><option value="">Choose branch</option>{branches.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</select></label>
        <label className="block min-w-0"><span className="mb-2 block text-xs muted">AI model</span><select aria-label="Model" value={model} disabled={busy} onChange={(e) => setModel(e.target.value)} className={field}><option value="auto">Automatic routing</option>{models.map((m) => <option key={m}>{m}</option>)}</select></label>
        <div className="flex items-center gap-2 pb-1 text-xs muted"><GitBranch size={14}/><span className="max-w-28 truncate">{branch || "No branch"}</span></div>
      </div>
      {!repo && <p className="mt-3 text-xs muted">Select a repository to start. Need to connect GitHub? <a className="text-indigo-200 hover:text-white" href="/repositories">Open repositories <ArrowUpRight className="inline" size={12}/></a></p>}
    </section>

    <section className="glass-panel flex min-h-[460px] flex-col overflow-hidden rounded-[26px]">
      <div className="flex items-center justify-between border-b border-[var(--edge)] px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2"><div className="grid size-8 place-items-center rounded-xl bg-white/[.06]"><Bot size={16}/></div><div><p className="text-xs font-semibold">Repository conversation</p><p className="text-[11px] muted">{repo ? `${repo} · ${branch || "Loading branch"}` : "Choose a repository to begin"}</p></div></div>
        <span className="guest-pill"><span className="guest-dot"/>{busy ? "Working" : "Ready"}</span>
      </div>

      <div ref={scrollRef} aria-live="polite" className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
        {messages.length === 0 && <div className="mx-auto flex max-w-lg flex-col items-center py-12 text-center">
          <div className="grid size-12 place-items-center rounded-2xl border border-white/10 bg-white/[.05]"><Sparkles size={21}/></div>
          <h2 className="mt-4 text-base font-semibold">What should we investigate?</h2>
          <p className="mt-2 text-sm leading-6 muted">Mulai dengan pertanyaan biasa. Agent akan membaca file yang relevan dan menampilkan langkah teknisnya secara transparan.</p>
          <div className="mt-5 grid w-full gap-2 sm:grid-cols-2">
            {["Explain the repository architecture", "Trace how authentication works", "Find the cause of a bug", "Review this repository for issues"].map((prompt) => <button key={prompt} type="button" disabled={!repo || !selectedHead} onClick={() => setDraft(prompt)} className="glass-soft rounded-xl px-3 py-3 text-left text-xs muted transition hover:text-white disabled:opacity-40">{prompt} <ArrowUpRight className="float-right" size={13}/></button>)}
          </div>
        </div>}
        {messages.map((message) => <article key={message.id} className={`flex gap-3 ${message.role === "user" ? "flex-row-reverse" : ""}`}>
          <div className={`grid size-8 shrink-0 place-items-center rounded-xl ${message.role === "user" ? "bg-white/[.08]" : "bg-indigo-200/10 text-indigo-100"}`}>{message.role === "user" ? <UserRound size={15}/> : <Bot size={16}/>}</div>
          <div className={`min-w-0 max-w-[min(88%,760px)] ${message.role === "user" ? "text-right" : ""}`}>
            <p className="mb-1 text-[11px] muted">{message.role === "user" ? "You" : "Dokter Repo Agent"}</p>
            <div className={`rounded-2xl px-4 py-3 text-sm leading-6 ${message.role === "user" ? "bg-white/[.07] text-white/90" : "glass-soft text-white/85"}`}><p className="whitespace-pre-wrap break-words">{message.content}</p></div>
            {message.proposal && <div className="mt-3 text-left"><ChangeReview {...message.proposal}/></div>}
          </div>
        </article>)}
        {busy && <div className="flex gap-3"><div className="grid size-8 place-items-center rounded-xl bg-indigo-200/10"><Bot size={16}/></div><div className="min-w-0 flex-1"><p className="text-[11px] muted">Dokter Repo Agent is working</p><div className="mt-2 flex items-center gap-2 text-xs muted"><LoaderCircle size={14} className="animate-spin"/>Investigating repository…</div></div></div>}
      </div>

      {events.length > 0 && <div className="border-t border-[var(--edge)] px-4 py-3 sm:px-5">
        <button type="button" onClick={() => setShowDetails((v) => !v)} aria-expanded={showDetails} className="flex w-full items-center justify-between text-xs font-medium"><span className="flex items-center gap-2"><TerminalSquare size={14}/> Developer activity <span className="muted font-normal">({events.length} events)</span></span><ChevronDown size={14} className={`transition-transform ${showDetails ? "rotate-180" : ""}`}/></button>
        {showDetails && <ol className="mt-3 max-h-44 space-y-2 overflow-y-auto">{events.map((event) => <li key={event.id} className="flex items-start gap-2 text-xs"><span className="mt-0.5 shrink-0">{event.state === "done" ? <CheckCircle2 size={13} className="text-emerald-200"/> : event.state === "failed" ? <ShieldAlert size={13} className="text-red-200"/> : <Circle size={13} className="animate-pulse text-indigo-200"/>}</span><code className="min-w-0 break-all text-white/60">{event.text}</code></li>)}</ol>}
      </div>}

      <form onSubmit={send} className="border-t border-[var(--edge)] p-3 sm:p-4">
        {error && <p role="alert" className="mb-2 text-xs text-red-200">{error}</p>}
        <div className="flex items-end gap-2 rounded-2xl border border-white/10 bg-black/15 p-2">
          <textarea aria-label="Message to AI Agent" rows={2} maxLength={8000} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} disabled={!repo || !selectedHead || busy} placeholder={repo ? "Ask about architecture, debugging, or code review…" : "Choose a repository first…"} className="min-h-12 max-h-40 min-w-0 flex-1 resize-y bg-transparent px-2 py-2 text-sm outline-none placeholder:text-white/30 disabled:opacity-50"/>
          <button type="submit" disabled={!repo || !selectedHead || !draft.trim() || busy} aria-label="Send message" className="primary-button !min-h-10 !px-3 disabled:opacity-40"><Send size={15}/></button>
        </div>
        <p className="mt-2 px-1 text-[10px] muted">Enter to send · Shift + Enter for new line · Repository writes always require your approval.</p>
      </form>
    </section>
    <p className="text-[11px] leading-5 muted">Conversation context is kept in this page session and is sent with follow-up prompts. It is not saved as persistent chat history; refreshing or opening a new workspace clears this thread.</p>
  </div>;
}
