# Spec: `slack-requirements`

A Slack bot that grills a user about a requirement, in a thread, until the requirement is unambiguous, then files it as a single GitHub issue an implementer (human or AI coding agent) can act on without reading the conversation.

Status: agreed design, v1. In progress: thread engagement (from mentions, DMs and `/requirements`), grilling replies, the draft preview, *Revisar*, *Cancelar*, *Crear* (filing), the repo allowlist and per-repo issue language are implemented. *Crear* on a draft without a repo files nothing and asks for one.

## Goals

- Turn a vague request in Slack into one self-contained GitHub issue.
- Ask the questions a senior engineer would ask before building, one round at a time, until no open decision remains.
- Look up facts (existing code, existing issues) itself instead of asking the user.
- File nothing without explicit human approval.

## Non-goals (v1)

- Breaking work into multiple issues or sub-issues. One conversation → one issue.
- Assigning issues, setting milestones, or managing projects.
- Multi-workspace distribution or Slack Marketplace listing.
- Cross-thread memory, analytics, or a database.
- Respecting each repo's own `.github/ISSUE_TEMPLATE`.
- Prompt evals (first follow-up after v1, see [Testing](#testing)).

## Users and language

- Primary users are Spanish speakers in a single Slack workspace.
- The bot converses in Spanish by default and mirrors the user's language if they write in another one.
- Fixed UI strings (buttons, confirmations, errors) are Spanish only, kept in one strings module. No i18n framework.
- Skill and system prompts are written in English and instruct the model to respond in the user's language.
- Any workspace member can use the bot: in channels it has been invited to, and in DMs. No user allowlist.

## Conversation flow

1. **Start.** A user mentions the bot in a channel, DMs it, or runs `/requirements <text>`. The bot always replies in a thread under the starting message, in DMs too. For `/requirements`, which has no message to thread under, the bot posts a parent message and works in its thread.
2. **Engage.** From then on the bot replies to every message in that thread without needing a new mention.
3. **Grill.** The bot runs the `grilling` skill through the Slack adapter: it asks rounds of numbered questions, each with a recommended answer, and the user answers. Between rounds it may call read-only tools to settle facts itself.
4. **Draft.** When no open questions remain, the bot posts a draft preview. A user can force the draft early with a phrase like "genera el ticket"; unresolved points then go under *Preguntas abiertas*.
5. **Approve.** The draft message carries three buttons:
   - **Crear**: files the issue. Anyone in the thread may click it. While a *Revisar* prompt is unanswered, *Crear* files nothing and asks, in Spanish, for the change to be answered first.
   - **Revisar**: the bot asks what to change; the user answers in the thread; the bot re-posts an updated draft. The answer forces a draft the way "genera el ticket" does, with a re-prompt to apply the change. Clicking again before the answer does not ask twice.
   - **Cancelar**: the bot acknowledges and stops engaging in the thread.
6. **File.** On *Crear*, the bot first marks the draft `filing` and removes its buttons, so no further click can file it again. Then it creates the issue, marks the draft `filed` and replies in the thread with its link. If GitHub fails, the draft goes back to `draft` with its buttons and the bot posts the error, so *Crear* can be retried. If marking the draft `filed` fails after the issue exists, the bot still replies with the link; the draft stays `filing` and cannot be filed twice. A `filing` draft closes the thread like a filed one, so no later draft in it can be filed. The cost: if GitHub fails and putting the draft back also fails, the thread closes without an issue. The user has seen the error and can start a new message.

Messages arriving in the same thread are processed sequentially, in order, through an in-process per-thread queue (Bolt does not order handlers). The slash command and button clicks call `ack()` immediately, then do the slow work. `/requirements` with no text only gets a private usage hint; if the bot cannot post where the command ran (e.g. not in the channel), it tells the user privately. The bot ignores messages with a subtype or a `bot_id`, so its own posts and edits never trigger it. A thread is engaged if the bot has posted in it; every turn reads the thread once, and that same read decides whether the thread is engaged; an in-memory cache of engaged threads skips the check (not the read) and is rebuilt lazily after a restart. When two messages arrive before the bot answers, the first reply answers both and the second turn posts nothing, since the bot already has the last word. A thread with a filing, filed or cancelled draft is closed; a new mention starts a new thread. In a closed thread the bot ignores plain replies. A mention there, or any reply in a closed DM thread, gets one short Spanish hint to start a new message. In DMs, the closing replies and the hint ask for a new message, not a mention.

## Target repository

- **Allowlist:** the set of repos the GitHub App is installed on, discovered at runtime by listing the App's installations and their repos (repo → installation). The bot never targets a repo outside that set. The list is cached for `allowlistMaxAgeMs` (`config.ts`); a repo missing from the cache is re-checked once before it is rejected, so a newly installed repo works without a restart. Repos match case-insensitively and are stored as GitHub spells them.
- **Validation:** the repo is checked when a draft is posted and again on *Crear* (the installation may have changed since). A draft never carries a repo outside the allowlist: if the model proposes one, the draft falls back to the channel default (when allowlisted) and the preview says the proposed repo is not available and lists the ones that are; with no allowlisted default, the bot asks for the repo instead (see *DMs*). *Crear* on a repo that is no longer allowlisted files nothing, says so with the same list, and keeps the draft open.
- **Channel default:** `config.ts` maps Slack channel IDs to a default repo (e.g. `#proj-foody` → `owner/foody`).
- **Inference:** if the conversation is clearly about a different allowlisted repo, the bot switches to it: the model's repo in the draft wins over the channel default whenever it is allowlisted. A channel default that is not allowlisted is ignored.
- **DMs:** no default; the bot asks for the repo or infers it from the conversation. If a proposed draft ends up with no allowlisted repo (a DM, or a channel whose default the App cannot access), the bot asks for the repo instead of posting the draft; when the model's repo was refused, the question names it and lists the available repos.
- **Visibility:** the chosen repo is always shown in the draft and can be changed via *Revisar* before filing.

## The issue

### Language

Per repo, configured in `config.ts`. Default: Spanish. Section headings follow the issue language.

### Template

Every issue uses this fixed structure (shown in Spanish; English equivalents used for English repos):

```markdown
## Contexto / Problema
Why this is needed. Who is affected.

## Requisitos
What must be true when this is done.

## Criterios de aceptación
- [ ] Testable, observable checks.

## Fuera de alcance
What this issue explicitly does not cover.

## Decisiones tomadas
Decisions reached during grilling, each with its reason.

## Preguntas abiertas
Only present if the draft was forced early.

---
Origen: <link to Slack thread>
```

### Writing standard

The issue is written for an AI coding agent, which also makes it clear for humans:

- Self-contained: no references that only make sense with the Slack thread open.
- Acceptance criteria are testable.
- Scope boundaries are explicit.

### Metadata

- Label: `requirements` (created in the repo if missing).
- No assignee, no milestone.

## Tools available to the model

All tools act on the target repo through the GitHub App installation.

| Tool | Access | Purpose |
|---|---|---|
| `search_issues` | read | Find duplicate or related issues and mention them. |
| `read_file` | read | Read README, docs, or code to settle facts. |
| `search_code` | read | Locate relevant code and conventions. |
| `create_issue` | write | Only invoked by the *Crear* button handler, never by the model directly. |

The model proposes the draft; the button handler performs the write. The model has no path to GitHub writes.

- The three read tools sit on a read-only `GithubReader` in `packages/github`, separate from the write client, and are bound to the turn's target repo in code: their inputs have no `repo` field. The turn's target repo is the latest draft's repo, else the channel default, else the last `owner/name` a person wrote in the thread (how a DM names its repo before the first draft), and only ever an allowlisted one. A turn with no such repo gets no research tools.
- Model-supplied search queries have every `repo:`, `org:` and `user:` qualifier removed (any case, negated or quoted) before the reader appends `repo:<target>`, since GitHub ORs several `repo:` qualifiers. A query that still carries a scope qualifier the strip cannot remove cleanly (e.g. inside parentheses), or that is left with no terms, is refused as an error tool result. The tool descriptions say so.
- Search returns at most 10 hits; every tool result is capped at 20,000 characters and marked as truncated beyond that.
- GitHub failures (rate limits, missing paths, invalid queries) go back to the model as error tool results; they never fail the turn.
- Tool calls are listed by name in the per-turn log line.

## State

Stateless in v1. The Slack thread is the source of truth.

- Each turn the bot reads the thread with `conversations.replies` (with `include_all_metadata=true`) and sends it to Claude.
- The current draft is split across the draft message: small flat fields (status `draft`/`filing`/`superseded`/`filed`/`cancelled`, repo, language, title, version) in Slack message metadata, and the markdown body in the message's top-level `text`. Slack documents no metadata size limit, so the body stays out of it.
- The body goes into `text` with `&`, `<` and `>` escaped. Reading it back undoes Slack's link rewriting first (a bare URL comes back as `<url>` or `<url|label>`, which stand for `url` and `label`), then the escaping, so the issue body and what the model sees are exactly what was drafted. The preview's markdown block shows the raw body; past Slack's 12,000-character limit for that block, only the preview is cut, with a Spanish note, and `text` keeps the whole body.
- Only the newest draft in a thread is current. Posting a draft marks every earlier open one `superseded` and removes its buttons. This is best effort, and a failure is only logged: button handlers act only when the clicked message is the thread's newest draft and its status is `draft`, whatever older drafts' metadata says.
- The parent message the bot posts for `/requirements` carries the requester and the command text in its metadata (`event_type` `requirements_opening`); each turn reads it as that user's opening message.
- A *Revisar* click posts a prompt whose metadata (`event_type` `requirements_revision`) marks the thread as waiting for the change until the next draft.
- When the thread is sent to Claude, each draft message is shown with its version, status, title and repo above the body, so a revision can keep or change them.
- Button handlers take the channel, message and thread from the click payload (`container.channel_id`, `container.message_ts`, `message.thread_ts`) and re-read the thread inside its queue, since click payloads are not documented to carry metadata. A failed read posts the Spanish error in the thread. Status changes are written back with `chat.update`.
- Long threads: when the history exceeds the context budget, drop the oldest messages first, always keeping the opening message and the latest draft that is not `superseded`. The budget is a character count (`contextBudgetChars` in `config.ts`), so it is measured without calling the API. The newest message, which the turn answers, is also always kept.

## Skills

Skills live in `packages/skills/`:

- `own/<name>/SKILL.md`: skills we write, in standard Agent Skills format so Claude Code can use them too.
- `vendor/<name>/`: third-party skills, copied in at a pinned commit.
- `skills.json`: manifest of vendored skills (source repo, path, commit SHA). `pnpm skills:sync` refreshes `vendor/` from it.

`skills.json` entries look like `{ "name": "grilling", "repo": "owner/repo", "path": "skills/grilling", "commit": "<40-char SHA>" }`. `name` is the folder under `vendor/`; `commit` must be a full SHA. `pnpm skills:sync` adds, re-fetches (when repo, path or commit change) and deletes folders so `vendor/` matches the manifest; each vendored folder carries a `.source.json` recording its pin, so an unchanged manifest is a no-op. `loadSkill(name)` looks in `own/` and `vendor/`; a name present in both is an error.

At runtime a skill is loaded from the repo (never from `~/.claude`) as `SKILL.md` plus its referenced files, then wrapped by a **Slack adapter** prompt that:

- Replaces Claude Code affordances (sub-agents, filesystem, shell) with the tools listed above.
- Sets Slack formatting (mrkdwn, short rounds that fit a message).
- Sets the response language rule.
- Defines the draft output contract (structured tool call that produces the draft).

v1 uses one skill: `grilling`, adapted from mattpocock's grilling skill.

## LLM

- Anthropic Messages API with a thin tool loop in a shared package.
- Default model: `claude-opus-5-5` for grilling and drafting, with effort set explicitly.
- The draft is produced by a strict-schema `propose_draft` tool called with `tool_choice: auto`, because this model rejects forced tool choice. If the model should have drafted but did not call the tool, the loop re-prompts once. "Should have" is detected in code only for a forced draft (after the bot's first round, the latest user turn asks for the ticket, e.g. "genera el ticket"); the re-prompt is a user turn marked as a note from the bot, since the Messages API has no mid-conversation system role. If the model still answers in text, that text is posted as a normal reply.
- `propose_draft` returns structured fields (title, repo, context, requirements, acceptance criteria, out of scope, decisions with reasons, open questions); code renders them into the fixed template, so the headings and *Origen* line never depend on the model. *Preguntas abiertas* is rendered whenever the list is non-empty.
- The system prompt ends with a *Target repository* section listing the allowlisted repos, each with its issue language, and the channel's default repo (or that there is none). The model writes the issue in the chosen repo's language.
- Model is configurable per skill in `config.ts`.

## Runtime and hosting

- Bolt for JavaScript in **Socket Mode**: the app opens an outbound WebSocket to Slack, so no public URL is needed and there is no 3-second ack constraint to work around.
- One long-running Node 24 process.
- Local: `pnpm dev`.
- Production: a single always-on container on Railway, built from `apps/slack-requirements/Dockerfile`.

## Configuration

Secrets, from `.env` locally (git-ignored) and Railway variables in production, validated at startup with zod; the process exits on invalid config:

| Variable | Purpose |
|---|---|
| `SLACK_BOT_TOKEN` | Bot token (`xoxb-`) |
| `SLACK_APP_TOKEN` | App-level token for Socket Mode (`xapp-`) |
| `ANTHROPIC_API_KEY` | Claude API |
| `GITHUB_APP_ID` | GitHub App ID |
| `GITHUB_APP_PRIVATE_KEY` | GitHub App private key (PEM) |

Non-secret config in a committed `config.ts`:

- Channel ID → default repo.
- Repo → issue language.
- Skill → model.

## Errors and observability

- Structured logs with pino, one line per turn: thread ID, skill, model, input/output tokens, latency, tool calls.
- Errors surface to users only as a short Spanish message in the thread ("Algo falló, intenta de nuevo."); details go to logs.

## Testing

- Unit tests with Vitest. Slack, GitHub and Anthropic clients sit behind interfaces with fakes for tests.
- Follow-up after v1: an eval set of scripted conversations replayed against the real model and graded by an LLM judge (e.g. "asked about scope before drafting", "draft has testable acceptance criteria").

## Package layout

```
apps/
  slack-requirements/     Bolt app, Dockerfile, config.ts
packages/
  skills/                 own/, vendor/, skills.json, loader
  llm/                    Anthropic client + tool loop
  github/                 GitHub App client + read/write tools
```

## Build order

1. Monorepo skeleton: pnpm workspaces, Turborepo, TypeScript, Biome, Vitest, CI.
2. `packages/skills`: loader, `grilling` skill, Slack adapter, sync script.
3. `packages/llm` and `packages/github`.
4. `apps/slack-requirements`: thread engagement → grilling → draft → approval → filing.
5. Deploy to Railway.
