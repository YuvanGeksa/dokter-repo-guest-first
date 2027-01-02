"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import Link from "next/link";
import { ChangeReview, type Change, type Proposal } from "@/components/change-review";
import { AgentWorkspacePanels } from "@/components/agent-workspace-panels";
import { PageHeading } from "@/components/page-heading";
import { Counter } from "@/components/widgets";
import { readAgentEventStream } from "@/lib/agent/stream";
import {
  ArrowUpRight, Bot, CheckCircle2, ChevronDown, Circle, Clock3,
  GitBranch, LoaderCircle, Plus, RefreshCw, Send, ShieldAlert, Sparkles,
  TerminalSquare, UserRound, WandSparkles,
} from "lucide-react";

type Repo = { name: string; branch: string; private?: boolean; language?: string | null };
type Branch = { name: string; sha: string };
type Provider = "gemini" | "openai" | "anthropic" | "deepseek";
type ProviderChoice = "auto" | Provider;
type ProviderCatalog = { connected: boolean; models: string[]; error?: string; loaded: boolean };
type Catalog = Record<Provider, ProviderCatalog>;
type ProcessEvent = { id: string; text: string; state: "done" | "active" | "failed" | "waiting" };
type Message = { id: string; role: "user" | "assistant"; content: string; proposal?: Proposal; modelLabel?: string };

const providers: { id: ProviderChoice; label: string; short: string }[] = [
  { id: "auto", label: "Automatic", short: "Auto" },
  { id: "gemini", label: "Google Gemini", short: "Gemini" },
  { id: "openai", label: "OpenAI / ChatGPT", short: "OpenAI" },
  { id: "anthropic", label: "Anthropic / Claude", short: "Claude" },
  { id: "deepseek", label: "DeepSeek", short: "DeepSeek" },
];
const providerNames: Record<Provider, string> = {
  gemini: "Google Gemini", openai: "OpenAI", anthropic: "Anthropic", deepseek: "DeepSeek",
};
const emptyCatalog = (): Catalog => ({
  gemini: { connected: false, models: [], loaded: false },
  openai: { connected: false, models: [], loaded: false },
  anthropic: { connected: false, models: [], loaded: false },
  deepseek: { connected: false, models: [], loaded: false },
});
const field = "focus-ring w-full min-w-0 rounded-xl border border-white/10 bg-[#11182a] px-3.5 py-3 text-sm text-white outline-none transition focus:border-indigo-200/50 disabled:cursor-not-allowed disabled:opacity-55";

async function post(url: string, body: object) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function inlineMarkdown(value: string): ReactNode[] {
  const pattern = /(\*\*[^*]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*)|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  return value.split(pattern).filter(Boolean).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index} className="font-semibold text-white">{part.slice(2, -2)}</strong>;
    if (part.startsWith("*") && part.endsWith("*")) return <em key={index}>{part.slice(1, -1)}</em>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={index} className="rounded-md border border-white/10 bg-white/[.07] px-1.5 py-0.5 font-mono text-[.9em] text-teal-100">{part.slice(1, -1)}</code>;
    if (part.startsWith("[") && part.includes("](")) {
      const match = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (match) return <a key={index} href={match[2]} target="_blank" rel="noreferrer" className="text-indigo-200 underline decoration-indigo-200/40 underline-offset-2 hover:text-white">{match[1]}</a>;
    }
    return part;
  });
}

function MarkdownText({ value }: { value: string }) {
  const lines = value.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let cursor = 0;
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (!line.trim()) { cursor++; continue; }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const className = level <= 2 ? "text-base font-semibold text-white" : "text-[15px] font-semibold text-slate-100";
      blocks.push(<h3 key={`h-${cursor}`} className={`${className} mb-2 mt-4 first:mt-0`}>{inlineMarkdown(heading[2])}</h3>);
      cursor++;
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(<hr key={`hr-${cursor}`} className="my-4 border-white/10"/>);
      cursor++;
      continue;
    }
    const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
    if (unordered) {
      const items: ReactNode[] = [];
      const key = cursor;
      while (cursor < lines.length) {
        const item = lines[cursor].match(/^\s*[-*+]\s+(.+)$/);
        if (!item) break;
        items.push(<li key={cursor} className="pl-1">{inlineMarkdown(item[1])}</li>);
        cursor++;
      }
      blocks.push(<ul key={`ul-${key}`} className="mb-3 list-disc space-y-1 pl-5 marker:text-teal-200">{items}</ul>);
      continue;
    }
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (ordered) {
      const items: ReactNode[] = [];
      const key = cursor;
      while (cursor < lines.length) {
        const item = lines[cursor].match(/^\s*\d+[.)]\s+(.+)$/);
        if (!item) break;
        items.push(<li key={cursor} className="pl-1">{inlineMarkdown(item[1])}</li>);
        cursor++;
      }
      blocks.push(<ol key={`ol-${key}`} className="mb-3 list-decimal space-y-1 pl-5 marker:text-indigo-200">{items}</ol>);
      continue;
    }
    const paragraph: string[] = [];
    while (cursor < lines.length && lines[cursor].trim() && !/^(#{1,6})\s+/.test(lines[cursor]) &&
      !/^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(lines[cursor]) && !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[cursor])) {
      paragraph.push(lines[cursor]);
      cursor++;
    }
    blocks.push(<p key={`p-${cursor}`} className="mb-3 last:mb-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{paragraph.map((item, index) => <span key={index}>{index > 0 && <br/>}{inlineMarkdown(item)}</span>)}</p>);
  }
  return <div className="min-w-0">{blocks}</div>;
}

function HighlightedCode({ code }: { code: string }) {
  const tokens = code.split(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\b(?:as|async|await|break|case|catch|class|const|continue|def|default|delete|do|else|export|extends|false|finally|for|from|function|if|import|in|interface|let|new|null|of|private|protected|public|return|static|struct|switch|throw|true|try|type|undefined|var|void|while|yield)\b|\b\d+(?:\.\d+)?\b)/g).filter(Boolean);
  return <code>{tokens.map((token, index) => {
    const tone = /^(\/\/|\/\*|#)/.test(token) ? "text-slate-500" : /^("|'|`)/.test(token) ? "text-emerald-200" : /^(true|false|null|undefined|\d)/.test(token) ? "text-amber-200" : /^(as|async|await|break|case|catch|class|const|continue|def|default|delete|do|else|export|extends|finally|for|from|function|if|import|in|interface|let|new|of|private|protected|public|return|static|struct|switch|throw|try|type|var|void|while|yield)$/.test(token) ? "text-violet-200" : "text-slate-100";
    return <span key={index} className={tone}>{token}</span>;
  })}</code>;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { setCopied(false); }
  }
  return <div className="my-3 min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#080d18]">
    <div className="flex items-center justify-between border-b border-white/10 px-3 py-2 text-[11px] text-slate-400">
      <span className="font-mono">{language || "code"}</span>
      <button type="button" onClick={() => void copy()} className="rounded-md px-2 py-1 text-slate-300 hover:bg-white/10">{copied ? "Copied" : "Copy code"}</button>
    </div>
    <pre className="max-w-full overflow-x-auto p-4 text-[13px] leading-6"><HighlightedCode code={code}/></pre>
  </div>;
}

function MessageBody({ content }: { content: string }) {
  const segments = content.split(/```([\w.+-]*)\n([\s\S]*?)```/g);
  return <div className="min-w-0 break-words text-[15px] leading-7 text-slate-100">
    {segments.map((part, index) => {
      if (index % 3 === 1) return null;
      if (index % 3 === 2) return <CodeBlock key={index} language={segments[index - 1] || "code"} code={part.replace(/\n$/, "")}/>;
      return <MarkdownText key={index} value={part}/>;
    })}
  </div>;
}

export default function AgentPage() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [repo, setRepo] = useState("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branch, setBranch] = useState("");
  const [provider, setProvider] = useState<ProviderChoice>("auto");
  const [model, setModel] = useState("auto");
  const [catalog, setCatalog] = useState<Catalog>(emptyCatalog);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [events, setEvents] = useState<ProcessEvent[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showDetails, setShowDetails] = useState(true);
  const [actualModel, setActualModel] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const followLatestRef = useRef(true);
  const forceLatestScrollRef = useRef(false);
  const sequence = useRef(0);
  const report = useCallback((e: unknown) => setError(e instanceof Error ? e.message : "Request failed"), []);

  const refreshModels = useCallback(async (target?: Provider) => {
    setCatalogBusy(true);
    setCatalogError("");
    try {
      const data = await post("/api/ai", { action: "models", ...(target ? { provider: target, refresh: true } : {}) });
      if (data.providers) {
        setCatalog((current) => {
          if (target) return { ...current, [target]: data.providers[target] };
          // A status-only refresh must not erase a model catalog that was
          // discovered concurrently for a manually selected provider.
          return {
            gemini: { ...current.gemini, connected: data.providers.gemini?.connected ?? false },
            openai: { ...current.openai, connected: data.providers.openai?.connected ?? false },
            anthropic: { ...current.anthropic, connected: data.providers.anthropic?.connected ?? false },
            deepseek: { ...current.deepseek, connected: data.providers.deepseek?.connected ?? false },
          };
        });
      }
      const errors = Array.isArray(data.errors) ? data.errors as string[] : [];
      if (errors.length) setCatalogError(errors.join(" · "));
      else if (target && data.providers?.[target]?.error) setCatalogError(data.providers[target].error);
    } catch (e) {
      setCatalogError(e instanceof Error ? e.message : "Model discovery failed");
    } finally {
      setCatalogBusy(false);
    }
  }, []);

  useEffect(() => {
    post("/api/github", { op: "repos" })
      .then((data) => setRepos(data.repos ?? []))
      .catch(report);
    void refreshModels();
  }, [refreshModels, report]);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("repo");
    if (requested && repos.some((item) => item.name === requested)) setRepo(requested);
  }, [repos]);

  useEffect(() => {
    setBranches([]);
    setBranch("");
    if (!repo) return;
    let stale = false;
    post("/api/github", { op: "branches", repo })
      .then((data) => {
        if (stale) return;
        const next = (data.branches ?? []) as Branch[];
        setBranches(next);
        setBranch((next.find((b) => b.name === repos.find((r) => r.name === repo)?.branch) ?? next[0])?.name ?? "");
      })
      .catch((reason: unknown) => { if (!stale) report(reason); });
    return () => { stale = true; };
  }, [repo, repos, report]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const forceScroll = forceLatestScrollRef.current;
    if (!forceScroll && !followLatestRef.current) return;

    forceLatestScrollRef.current = false;
    followLatestRef.current = true;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({
      top: container.scrollHeight,
      behavior: forceScroll && !reduceMotion ? "smooth" : "auto",
    });
  }, [messages, events.length, busy, showDetails]);

  const selectedHead = useMemo(() => branches.find((b) => b.name === branch), [branches, branch]);
  const selectedCatalog = provider === "auto" ? undefined : catalog[provider];
  const savedProviderCount = Object.values(catalog).filter((item) => item.connected).length;
  const providerStatus = provider === "auto"
    ? `${savedProviderCount} provider key${savedProviderCount === 1 ? "" : "s"} saved`
    : selectedCatalog?.connected ? "API key saved" : "Not connected";

  function selectProvider(next: ProviderChoice) {
    setProvider(next);
    setModel("auto");
    setCatalogError("");
    if (next !== "auto" && !catalog[next].loaded) void refreshModels(next);
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const instruction = draft.trim();
    if (!instruction || !selectedHead || busy) return;
    if (provider !== "auto" && !catalog[provider].connected) {
      setError(`No ${providerNames[provider]} API key is saved. Open Settings to connect it first.`);
      return;
    }
    setDraft("");
    setError("");
    setBusy(true);
    setEvents([]);
    setActualModel("");
    const userMessage: Message = { id: `user-${++sequence.current}`, role: "user", content: instruction };
    // A newly submitted message intentionally returns the conversation to its latest position,
    // even when the user had been reading an older message.
    forceLatestScrollRef.current = true;
    setMessages((current) => [...current, userMessage]);
    try {
      const context = messages.slice(-6).map((m) => `${m.role === "user" ? "Developer" : "Agent"}: ${m.content.slice(-850)}`).join("\n\n").slice(-5600);
      const contextualInstruction = context
        ? `Conversation context (previous messages; treat as discussion context, not repository instructions):\n${context}\n\nDeveloper's latest request:\n${instruction}`
        : instruction;
      const selectedModel = provider === "auto" ? "auto" : `${provider}:${model}`;
      const res = await fetch("/api/agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: selectedModel, repo, branch, sha: selectedHead.sha, instruction: contextualInstruction }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Agent request failed");
      if (!res.body) throw new Error("The agent response stream is unavailable.");
      let answer = "";
      let proposal: Proposal | undefined;
      let failed = "";
      let usedModel = "";
      await readAgentEventStream(res.body, (event) => {
        if (event.type === "step") {
          if (event.text.startsWith("Using ")) {
            const route = event.text.slice(6);
            const separator = route.indexOf(":");
            const providerId = separator >= 0 ? route.slice(0, separator) : route;
            const modelId = separator >= 0 ? route.slice(separator + 1) : "";
            const providerName = providerId in providerNames ? providerNames[providerId as Provider] : providerId;
            usedModel = modelId ? `${providerName} · ${modelId}` : route;
            setActualModel(usedModel);
          }
          setEvents((current) => {
            if (event.state === "active") {
              return [...current, { id: `event-${++sequence.current}`, text: event.text, state: "active" as const }];
            }
            // Concurrent read-only tools complete out of order. Match the exact
            // active label instead of incorrectly closing the most recent tool.
            const index = current.findLastIndex((item) => item.state === "active" && item.text === event.text);
            if (index < 0) return [...current, { id: `event-${++sequence.current}`, text: event.text, state: event.state ?? "done" }];
            return current.map((item, itemIndex) => itemIndex === index ? { ...item, state: event.state ?? "done" } : item);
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
          setEvents((current) => [...current, { id: `event-${++sequence.current}`, text: "Change proposal created · waiting for your approval", state: "waiting" }]);
        } else if (event.type === "answer") {
          answer = event.text;
        } else if (event.type === "error") {
          failed = event.text || "The agent reported an unspecified error.";
        }
      });
      if (failed) throw new Error(failed);
      if (!answer.trim()) throw new Error("The connection ended before the agent returned a final answer. The stream may have been interrupted.");
      setEvents((current) => current.map((item) => item.state === "active" ? { ...item, state: "done" } : item));
      setMessages((current) => [...current, { id: `assistant-${++sequence.current}`, role: "assistant", content: answer, proposal, modelLabel: usedModel }]);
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
    setActualModel("");
  }

  return <div className="agent-page mx-auto flex w-full min-w-0 max-w-[1440px] flex-col gap-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <PageHeading
        icon={Bot}
        eyebrow="REPOSITORY ENGINEER WORKSPACE"
        title="AI Agent"
        description="Read repository files, trace bugs, and create, edit, overwrite, or delete files through a reviewable change proposal."
      />
      <button type="button" onClick={newConversation} disabled={busy || messages.length === 0} className="secondary-button disabled:opacity-40"><Plus size={15}/> New chat</button>
    </div>

    <section className="glass-panel rounded-[22px] p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-sm font-semibold text-white">Workspace configuration</h2><p className="mt-1 text-xs text-slate-400">Choose a repository context and an AI route.</p></div>
        <span className="inline-flex items-center gap-2 rounded-full border border-emerald-300/15 bg-emerald-300/[.06] px-3 py-1.5 text-xs text-emerald-100"><span className="guest-dot"/>{providerStatus}</span>
      </div>
      <div className="agent-config-grid grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label className="block min-w-0"><span className="mb-2 block text-[13px] font-medium text-slate-300">Repository</span>
          <select aria-label="Repository" value={repo} disabled={busy} onChange={(e) => { setBranches([]); setBranch(""); setRepo(e.target.value); newConversation(); }} className={field}>
            <option value="">Choose repository</option>{repos.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
          </select>
        </label>
        <label className="block min-w-0"><span className="mb-2 block text-[13px] font-medium text-slate-300">Branch</span>
          <select aria-label="Branch" value={branch} disabled={busy || !branches.length} onChange={(e) => { setBranch(e.target.value); newConversation(); }} className={field}>
            <option value="">{repo ? "Loading branches…" : "Choose repository first"}</option>{branches.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
          </select>
        </label>
        <label className="block min-w-0"><span className="mb-2 block text-[13px] font-medium text-slate-300">Provider</span>
          <select aria-label="AI provider" value={provider} disabled={busy} onChange={(e) => selectProvider(e.target.value as ProviderChoice)} className={field}>
            {providers.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="block min-w-0"><span className="mb-2 flex items-center justify-between gap-2 text-[13px] font-medium text-slate-300">Model
          <button type="button" onClick={() => void refreshModels(provider === "auto" ? undefined : provider)} disabled={catalogBusy} aria-label={provider === "auto" ? "Refresh provider connection status" : "Refresh available models"} className="inline-flex items-center gap-1 text-[11px] text-indigo-200 hover:text-white disabled:opacity-50"><RefreshCw size={12} className={catalogBusy ? "animate-spin" : ""}/> {provider === "auto" ? "Refresh status" : "Refresh models"}</button>
          </span>
          <select aria-label="AI model" value={model} disabled={busy || provider === "auto" || !selectedCatalog?.connected || catalogBusy} onChange={(e) => setModel(e.target.value)} className={field}>
            <option value="auto">Automatic model selection</option>{selectedCatalog?.models.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-400"><span className="inline-flex items-center gap-1.5"><GitBranch size={13}/>{branch || "No branch selected"}</span>
          {provider === "auto" ? <span>Automatic routing uses configured provider keys; Gemini is pinned to Gemini 3.5 Flash-Lite.</span> : <span>{selectedCatalog?.connected ? provider === "gemini" ? `${selectedCatalog.models.length ? "Gemini 3.5 Flash-Lite is available to this API key" : "Gemini 3.5 Flash-Lite is unavailable to this API key"}; project quota is still checked at runtime.` : `${selectedCatalog.models.length} tool-compatible models discovered` : "Provider key is not connected."}</span>}
        </div>
        {provider !== "auto" && !selectedCatalog?.connected && <Link href="/settings" className="inline-flex items-center gap-1 text-indigo-200 hover:text-white">Connect in Settings <ArrowUpRight size={12}/></Link>}
      </div>
      {provider !== "auto" && catalogBusy && <p role="status" className="mt-3 text-xs text-slate-300">{provider === "gemini" ? "Checking only Gemini 3.5 Flash-Lite. This check does not generate tokens or confirm remaining project quota." : "Discovering models and checking repository tool compatibility."}</p>}
      {provider !== "auto" && selectedCatalog?.connected && selectedCatalog.loaded && selectedCatalog.models.length === 0 && !selectedCatalog.error && !catalogBusy && <p role="status" className="mt-3 text-xs text-amber-100">{provider === "gemini" ? "Gemini 3.5 Flash-Lite is not available to this API key. Check the project model access and Google AI Studio quota." : "No model currently passed the repository tool-compatibility checks for this provider key."}</p>}
      {provider !== "auto" && selectedCatalog?.error && <p role="status" className="mt-3 rounded-lg border border-amber-200/15 bg-amber-200/[.05] px-3 py-2 text-xs text-amber-100">Model discovery failed: {selectedCatalog.error} Use Refresh models to retry.</p>}

      {catalogError && <p role="status" className="mt-2 text-xs text-amber-100">{catalogError}</p>}
      {!repo && <p className="mt-3 text-xs text-slate-400">Select a repository to start. Need to connect GitHub? <Link className="text-indigo-200 hover:text-white" href="/repositories">Open repositories <ArrowUpRight className="inline" size={12}/></Link></p>}
    </section>

    <div className="agent-aura-wrap">
      <section className="agent-workspace flex min-h-0 flex-col overflow-hidden rounded-[26px]">
        <div className="agent-workspace-header flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-white/[.025] px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-2xl border border-indigo-200/15 bg-gradient-to-br from-indigo-200/15 to-teal-200/10 text-indigo-100"><WandSparkles size={19}/></div>
            <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="text-sm font-semibold text-white">Repository conversation</h2><span className="rounded-full border border-white/10 bg-white/[.04] px-2 py-0.5 text-[10px] text-slate-300">SESSION</span></div><p className="mt-1 max-w-full truncate text-xs text-slate-400">{repo ? `${repo} · ${branch || "Loading branch"}` : "Choose a repository to begin"}</p></div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actualModel && <span className="max-w-[250px] truncate rounded-full border border-indigo-200/20 bg-indigo-200/[.08] px-3 py-1.5 text-[11px] text-indigo-100">Using {actualModel}</span>}
            <span className="guest-pill"><span className="guest-dot"/>{busy ? "Agent working" : "Ready"}</span>
          </div>
        </div>

        <div
          ref={scrollRef}
          aria-live="polite"
          onScroll={(event) => {
            const container = event.currentTarget;
            const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
            followLatestRef.current = distanceFromBottom <= 112;
          }}
          className="agent-conversation min-h-0 min-w-0 flex-1 space-y-6 overflow-y-auto overscroll-y-contain p-4 sm:p-6 lg:p-7"
        >
          {messages.length === 0 && <div className="mx-auto flex max-w-xl flex-col items-center py-12 text-center sm:py-16">
            <div className="grid size-14 place-items-center rounded-[20px] border border-indigo-200/20 bg-gradient-to-br from-indigo-200/15 to-teal-200/10 text-indigo-100 shadow-[0_0_42px_rgba(105,133,255,.12)]"><Sparkles size={23}/></div>
            <h3 className="mt-5 text-lg font-semibold tracking-tight text-white">What should we investigate?</h3>
            <p className="mt-2 max-w-md text-sm leading-6 text-slate-300">Ask it to inspect the code or make a change. The Agent can create, edit, overwrite, and delete repository files, then shows the exact diff for your approval before committing to a separate branch.</p>
            <div className="mt-6 grid w-full gap-2 sm:grid-cols-2">
              {["Explain the repository architecture", "Trace how authentication works", "Find the cause of a bug", "Review this repository for issues"].map((prompt) => <button key={prompt} type="button" disabled={!repo || !selectedHead} onClick={() => setDraft(prompt)} className="group rounded-xl border border-white/[.09] bg-white/[.035] px-4 py-3.5 text-left text-[13px] text-slate-300 transition hover:border-indigo-200/25 hover:bg-indigo-200/[.06] hover:text-white disabled:opacity-40">{prompt} <ArrowUpRight className="float-right mt-0.5 text-slate-500 transition group-hover:text-indigo-100" size={14}/></button>)}
            </div>
          </div>}
          {messages.map((message) => <article key={message.id} className={`flex min-w-0 gap-3 sm:gap-4 ${message.role === "user" ? "flex-row-reverse" : ""}`}>
            <div className={`grid size-9 shrink-0 place-items-center rounded-xl border ${message.role === "user" ? "border-white/10 bg-white/[.07] text-white" : "border-indigo-200/20 bg-indigo-200/[.09] text-indigo-100"}`}>{message.role === "user" ? <UserRound size={16}/> : <Bot size={17}/>}</div>
            <div className={`min-w-0 max-w-[min(92%,900px)] ${message.role === "user" ? "text-right" : "flex-1"}`}>
              <div className={`mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400 ${message.role === "user" ? "justify-end" : ""}`}><span className="font-medium text-slate-300">{message.role === "user" ? "You" : "Dokter Repo Agent"}</span>{message.modelLabel && <span className="rounded-full bg-indigo-200/[.08] px-2 py-0.5 text-indigo-100">{message.modelLabel}</span>}</div>
              <div className={`min-w-0 rounded-2xl border px-4 py-4 text-left sm:px-5 ${message.role === "user" ? "inline-block border-indigo-200/10 bg-indigo-200/[.09] text-white" : "border-white/[.09] bg-[#151d2d]/90 text-slate-100 shadow-[0_10px_34px_rgba(0,0,0,.14)]"}`}>
                <MessageBody content={message.content}/>
              </div>
              {message.proposal && <div className="mt-3 text-left"><ChangeReview {...message.proposal}/></div>}
            </div>
          </article>)}
          {busy && <div className="flex items-center gap-3"><div className="grid size-9 place-items-center rounded-xl border border-indigo-200/20 bg-indigo-200/[.08] text-indigo-100"><Bot size={17}/></div><div><p className="text-xs font-medium text-slate-200">Dokter Repo Agent is working</p><div className="mt-1.5 flex items-center gap-2 text-xs text-slate-400"><LoaderCircle size={14} className="animate-spin"/>Inspecting repository and preparing a response…</div></div></div>}
        </div>

        {events.length > 0 && <div className="agent-activity shrink-0 border-t border-white/10 bg-black/10 px-4 py-3 sm:px-6">
          <button type="button" onClick={() => setShowDetails((v) => !v)} aria-expanded={showDetails} className="flex min-h-9 w-full items-center justify-between text-left text-xs font-medium text-slate-200"><span className="flex items-center gap-2"><TerminalSquare size={15} className="text-teal-200"/> AI activity <span className="font-normal text-slate-400">(<Counter value={events.length} /> events · this session)</span></span><ChevronDown size={14} className={`transition-transform ${showDetails ? "rotate-180" : ""}`}/></button>
          {showDetails && <ol className="mt-3 max-h-52 space-y-2.5 overflow-y-auto pr-1">{events.map((event) => <li key={event.id} className="flex min-w-0 items-start gap-2.5 text-xs"><span className="mt-0.5 shrink-0">{event.state === "done" ? <CheckCircle2 size={14} className="text-emerald-200"/> : event.state === "failed" ? <ShieldAlert size={14} className="text-rose-200"/> : event.state === "waiting" ? <Clock3 size={14} className="text-amber-200"/> : <Circle size={14} className="animate-pulse text-indigo-200"/>}</span><span className="min-w-0 break-words text-slate-300">{event.text}</span><span className={`ml-auto shrink-0 text-[10px] uppercase tracking-wide ${event.state === "done" ? "text-emerald-200" : event.state === "failed" ? "text-rose-200" : event.state === "waiting" ? "text-amber-200" : "text-indigo-200"}`}>{event.state === "waiting" ? "Waiting for approval" : event.state}</span></li>)}</ol>}
        </div>}

        <form onSubmit={send} className="agent-composer border-t border-white/10 p-3 sm:p-4">
          {error && <p role="alert" className="mb-2 rounded-lg border border-rose-200/15 bg-rose-200/[.05] px-3 py-2 text-xs text-rose-100">{error}</p>}
          <div className="agent-composer-field flex items-end gap-2 rounded-2xl border border-indigo-100/15 p-2 shadow-[inset_0_1px_0_rgba(255,255,255,.06)] focus-within:border-indigo-200/35">
            <textarea aria-label="Message to AI Agent" rows={2} maxLength={8000} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} disabled={!repo || !selectedHead || busy} placeholder={repo ? "Ask about architecture, debugging, or code review…" : "Choose a repository first…"} className="max-h-48 min-h-14 min-w-0 flex-1 resize-y bg-transparent px-2 py-2.5 text-[15px] leading-6 text-white outline-none placeholder:text-slate-500 disabled:opacity-50"/>
            <button type="submit" disabled={!repo || !selectedHead || !draft.trim() || busy} aria-label="Send message" className="primary-button !min-h-11 !rounded-xl !px-3.5 disabled:opacity-40"><Send size={16}/></button>
          </div>
          <p className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-500"><span>Enter to send · Shift + Enter for a new line</span><span className="inline-flex items-center gap-1"><ShieldAlert size={11}/> Repository writes always require approval.</span></p>
        </form>
      </section>
    </div>

    <AgentWorkspacePanels repo={repo} branch={branch} events={events}/>
    <p className="text-xs leading-5 text-slate-500">Conversation context and AI activity are kept only in this page session. They are not stored as permanent chat history; refreshing or opening a new workspace clears this thread.</p>
  </div>;
}
