# AI Agent investigation limits

The repository Agent uses a bounded execution budget. Read-only preflight inspection and model-requested repository tools share the same budget; identical tool requests reuse their result. Parallel read-only calls preserve one tool response per provider call, while proposed file changes are serialized to avoid concurrent writes to the in-memory proposal.

Default server-side limits:

- `DOKTER_AGENT_MAX_TOOL_CALLS=24` — maximum unique tool executions in one run (allowed configuration range: 8–40).
- `DOKTER_AGENT_MAX_TURNS=16` — maximum provider round trips reserved for investigation and finalization (allowed range: 6–24).
- `DOKTER_AGENT_TIMEOUT_MS=200000` — overall agent execution time in milliseconds (allowed range: 30000–240000).

Set these variables only in the server environment (for example, Vercel Project Settings → Environment Variables). They are not browser settings and must not contain credentials. Invalid or out-of-range values fall back to the supported bounds/defaults.

Bug-investigation requests such as “Temukan error di project ini”, “Find bugs”, “Audit source code”, or “Check TypeScript errors” trigger a deterministic, read-only preflight. It selects manifests, framework/lint/build configuration, CI workflows, entry points, API routes, relevant library files, and a small number of tests. It does not read every repository file and does not execute shell commands. Model-requested tools can progressively inspect additional relevant files within the remaining budget.

When the tool, turn, or time budget is reached, the Agent preserves complete provider tool-call cycles and asks the selected provider for a partial evidence-based report without additional tools. The report must state files inspected, omitted or unreadable evidence, and checks that were not performed. If the provider cannot produce that report, the Agent returns an actionable error instead of claiming a successful investigation.

The project currently has no arbitrary repository shell-execution mechanism. The Agent therefore cannot independently run `npm test`, `npm run typecheck`, or `npm run build` inside the connected repository. Those results must come from a trusted CI/build integration or from an explicit supported execution feature; the Agent must not invent them.
