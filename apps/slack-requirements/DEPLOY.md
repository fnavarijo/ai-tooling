# Deploying slack-requirements

Production is one always-on container on Railway, built from `apps/slack-requirements/Dockerfile` with the monorepo root as build context. The bot connects to Slack over Socket Mode (outbound WebSocket), so it needs no public URL. Secrets are Railway variables; non-secret settings are in the committed `src/config.ts`.

You need: admin rights in the Slack workspace, an account or org that owns the target repos on GitHub, an Anthropic API key and a Railway project.

## 1. Slack app

1. Go to <https://api.slack.com/apps> → **Create New App** → **From a manifest**, pick the workspace and paste [`slack-manifest.yaml`](slack-manifest.yaml).
2. **Basic Information → App-Level Tokens → Generate Token and Scopes**: add the scope `connections:write`. The `xapp-…` token is `SLACK_APP_TOKEN`.
3. **Install App → Install to Workspace**. The **Bot User OAuth Token** (`xoxb-…`) is `SLACK_BOT_TOKEN`.
4. In each channel the bot should listen in: `/invite @requirements`.

When the manifest changes later, paste the new version under **App Manifest** and reinstall if Slack asks for it.

## 2. GitHub App

1. GitHub → **Settings → Developer settings → GitHub Apps → New GitHub App** (under the org's settings if the repos belong to an org).
2. Name it, set any homepage URL (the repo URL is fine) and **uncheck Webhook → Active**: the bot needs no webhooks.
3. **Repository permissions**:
   - Issues: **Read and write** (creates issues and labels)
   - Contents: **Read-only** (reads the repo's code and docs)
   - Metadata: **Read-only** (mandatory)
4. **Where can this GitHub App be installed?** Only on this account. Create the App.
5. On the App's **General** page, the **App ID** is `GITHUB_APP_ID`. Under **Private keys → Generate a private key** GitHub downloads a `.pem` file: that is `GITHUB_APP_PRIVATE_KEY`.
6. **Install App** → choose the account → **Only select repositories** → pick every repo the bot may file issues in. The repos the App can access are the bot's allowlist: it refuses any other repo up front, with a message in the thread that lists the repos it can use, so nothing is filed there. Repos added to the installation later work without a restart.

## 3. Anthropic API key

Create a key at <https://console.anthropic.com> → **API Keys**. That is `ANTHROPIC_API_KEY`. The organization needs access to the model set per skill in `src/config.ts`.

## 4. Channel → repo map

Edit `src/config.ts` and commit:

- `channelRepos`: Slack channel ID → default repo, e.g. `C0123456789: "acme/foody"`. The channel ID is at the bottom of the channel's **View channel details** dialog.
- `repoLanguages`: repo → issue language. Repos not listed get Spanish issues.

Each repo in `channelRepos` must also be in the GitHub App installation (step 2.6). Railway redeploys on push.

## 5. Railway service

1. New project → **Deploy from GitHub repo** → `fnavarijo/ai-tooling`, branch `main`.
2. Service **Settings**:
   - **Root Directory**: leave empty. The Docker build context must be the repo root.
   - **Replicas**: 1. Thread ordering relies on an in-process queue, so a second replica would break it.
   - **Networking**: no public domain is needed.
   - **Watch Paths** (optional, to skip redeploys for unrelated changes): `apps/slack-requirements/**`, `packages/**`, `pnpm-lock.yaml`.
3. Service **Variables**:

   | Variable                  | Value                                |
   | ------------------------- | ------------------------------------ |
   | `RAILWAY_DOCKERFILE_PATH` | `apps/slack-requirements/Dockerfile` |
   | `SLACK_BOT_TOKEN`         | `xoxb-…` from step 1.3               |
   | `SLACK_APP_TOKEN`         | `xapp-…` from step 1.2               |
   | `ANTHROPIC_API_KEY`       | from step 3                          |
   | `GITHUB_APP_ID`           | numeric App ID from step 2.5         |
   | `GITHUB_APP_PRIVATE_KEY`  | the `.pem` contents, see below       |

   **Private key.** The app accepts the PEM with real newlines or on one line with literal `\n`. The one-line form survives every editor, so prefer it:

   ```sh
   awk '{ sub(/\r$/, ""); printf "%s\\n", $0 }' your-app.private-key.pem | pbcopy
   ```

   Paste the result as the value, without surrounding quotes.

4. Deploy. The deploy logs end with `connected over Socket Mode`. If a variable is missing or malformed the process logs `Invalid environment configuration` with the variable names and exits.

## 6. Smoke test

In a channel from `channelRepos`, mention the bot with a requirement, answer its questions until it posts a draft, press **Crear**, and open the issue link it replies with.

## Building the image locally

```sh
docker build -f apps/slack-requirements/Dockerfile -t slack-requirements .
docker run --rm --env-file apps/slack-requirements/.env slack-requirements
```

`docker run --env-file` keeps quotes as part of the value, so write `GITHUB_APP_PRIVATE_KEY` without quotes there.
