# ai-tooling

Monorepo of apps that automate workflows with Claude. TypeScript, pnpm workspaces, Turborepo.

- `apps/*`: deployable apps, one folder each.
- `packages/*`: shared code, published internally as `@ai-tooling/*`.
- `docs/specs/*`: one spec per app. Read the app's spec before changing its behaviour; update the spec in the same change when behaviour changes.

## Conventions

- Node 24, TypeScript strict. Biome for lint and format, Vitest for tests.
- External services (Slack, GitHub, Anthropic) sit behind interfaces; tests use fakes, never live calls.
- Skills live in `packages/skills/`: our own under `own/`, third-party under `vendor/` pinned in `skills.json` and refreshed with `pnpm skills:sync`. Edit vendored skills only by re-syncing; adapt them through wrapper prompts.
- Prompts and skills are written in English. User-facing output is in the user's language (Spanish by default).
- Secrets come from env vars validated with zod at startup; non-secret settings live in each app's committed `config.ts`.

## Apps

- `slack-requirements`: Slack bot that grills users about a requirement and files one GitHub issue. Spec: `docs/specs/slack-requirements.md`.

## Agent skills

### Issue tracker

GitHub Issues on `fnavarijo/ai-tooling`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` and `docs/adr/`, created when first needed. See `docs/agents/domain.md`.
