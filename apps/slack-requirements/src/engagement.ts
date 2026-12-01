import { createResearchTools, type GithubClient, type GithubReader } from "@ai-tooling/github";
import {
  type Effort,
  type LlmClient,
  runToolLoop,
  type ToolLoopResult,
  type Usage,
} from "@ai-tooling/llm";
import { createRepoAllowlist } from "./allowlist.js";
import { config } from "./config.js";
import { toConversation } from "./conversation.js";
import {
  closedDraftBlocks,
  type DraftState,
  draftForModel,
  draftMessage,
  type IssueLanguage,
  parseDraftInput,
  proposeDraftTool,
  readDraftState,
} from "./draft.js";
import { asksForDraft, repromptToDraft } from "./force-draft.js";
import { createKeyedQueue } from "./keyed-queue.js";
import { isRevisionPending, repromptToRevise, revisionPrompt } from "./revision.js";
import type { SlackPort, ThreadMessage } from "./slack-port.js";
import { strings } from "./strings.js";

/** The subset of pino the engagement logic uses. */
export interface Logger {
  info(details: Record<string, unknown>, message: string): void;
  error(details: Record<string, unknown>, message: string): void;
}

/** A skill ready to run: its Slack-adapted system prompt and the model settings for it. */
export interface RunnableSkill {
  name: string;
  systemPrompt: string;
  model: string;
  effort: Effort;
}

/** Where issues go and in which language (see spec, "Target repository" and "The issue"). */
export interface RepoSettings {
  /** Slack channel ID → default `owner/name`. */
  channelDefaults: Record<string, string>;
  /** `owner/name` → issue language; Spanish when absent. */
  languages: Record<string, IssueLanguage>;
}

export interface EngagementDeps {
  slack: SlackPort;
  llm: LlmClient;
  /** Only the Crear handler writes to GitHub; the model never gets this client. */
  github: GithubClient;
  /** Read-only GitHub access behind the model's research tools, scoped to the target repo. */
  reader?: GithubReader;
  skill: RunnableSkill;
  log: Logger;
  /** Our bot's `bot_id` (from `auth.test`), used to recognise our own posts in a thread. */
  botId: string;
  /** Our bot's user ID (from `auth.test`), used to recognise mentions. */
  botUserId: string;
  repos: RepoSettings;
  /** Context budget in characters; longer threads are trimmed. Defaults to `config.contextBudgetChars`. */
  contextBudgetChars?: number;
}

export interface MentionEvent {
  channel: string;
  ts: string;
  threadTs?: string;
  user?: string;
  text: string;
}

export interface MessageEvent {
  channel: string;
  ts: string;
  threadTs?: string;
  user?: string;
  text: string;
  subtype?: string;
  botId?: string;
  /** Slack's `channel_type`: `im` for a DM with the bot. */
  channelType?: string;
}

/** `/requirements <text>`: who ran it, where, and the request. */
export interface CommandEvent {
  channel: string;
  user: string;
  text: string;
}

/** Slack `event_type` of the parent message the bot posts for `/requirements`; carries the request. */
export const OPENING_EVENT_TYPE = "requirements_opening";

/** A click on a draft's button: where the draft message is and who clicked. */
export interface DraftClick {
  channel: string;
  messageTs: string;
  user: string;
}

/**
 * Decides which Slack events the bot answers, and answers them by running the skill over the
 * whole thread. Stateless apart from caches: every turn rebuilds the conversation from Slack.
 *
 * A thread is engaged once the bot has posted in it. Engaged threads are cached in memory;
 * on a miss (e.g. after a restart) the turn's own read of the thread decides. A thread whose
 * draft was filed or cancelled is closed: the bot no longer answers in it.
 */
export function createEngagement(deps: EngagementDeps) {
  const { slack, llm, github, reader, skill, log, botId, botUserId, repos } = deps;
  const budgetChars = deps.contextBudgetChars ?? config.contextBudgetChars;
  const allowlist = createRepoAllowlist(() => github.listRepos(), {
    maxAgeMs: config.allowlistMaxAgeMs,
  });
  const engaged = new Set<string>();
  const enqueue = createKeyedQueue();
  const key = (channel: string, threadTs: string) => `${channel}:${threadTs}`;

  const draftsIn = (thread: ThreadMessage[]) =>
    thread.flatMap((m) => {
      const state = m.botId === botId ? readDraftState(m.metadata) : undefined;
      return state ? [state] : [];
    });
  const isClosed = (thread: ThreadMessage[]) =>
    draftsIn(thread).some((d) => d.status === "filed" || d.status === "cancelled");

  /** Reads the thread, asks Claude for the next reply or a draft, and posts it. */
  async function takeTurn(
    channel: string,
    threadTs: string,
    trigger: MentionEvent | MessageEvent,
    thread: ThreadMessage[],
  ): Promise<void> {
    const threadId = key(channel, threadTs);
    if (isClosed(thread)) return;
    const readable = withOpeningsAsUser(withDraftsSpelledOut(thread, botId), botId);
    const messages = toConversation(withTrigger(readable, trigger), {
      botId,
      botUserId,
      skipBotTexts: [strings.genericError],
      budgetChars,
    });
    // An earlier turn already answered everything (e.g. two quick messages, one reply).
    // Sending a conversation that ends with the assistant would also be a prefill, which the model rejects.
    const last = messages.at(-1);
    if (last?.role !== "user") return;
    // After Revisar, the user's answer is the change: insist on an updated draft.
    const revising = isRevisionPending(thread, botId);
    // Only once the bot has asked a round: an opening request may just talk about tickets.
    const forced =
      revising ||
      (messages.some((m) => m.role === "assistant") &&
        typeof last.content === "string" &&
        asksForDraft(last.content));

    // Research tools act on the target repo only; with none yet, the model gets no tools.
    const allowed = await allowlist.list();
    const researchRepo = reader ? await researchTarget(channel, thread, allowed) : undefined;
    const started = performance.now();
    const logTurn = (outcome: string, usage: Usage, toolCalls: string[]) =>
      log.info(
        {
          threadId,
          skill: skill.name,
          model: skill.model,
          outcome,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          latencyMs: Math.round(performance.now() - started),
          toolCalls,
        },
        "turn",
      );

    let result: ToolLoopResult;
    try {
      result = await runToolLoop({
        client: llm,
        model: skill.model,
        effort: skill.effort,
        system: `${skill.systemPrompt}\n${repoContext(repos, channel, allowed, researchRepo)}`,
        messages,
        tools: researchRepo && reader ? createResearchTools(reader, researchRepo) : [],
        finishTool: proposeDraftTool,
        ...(forced ? { repromptToFinish: revising ? repromptToRevise : repromptToDraft } : {}),
      });
    } catch (error) {
      // Usage of a failed loop is unknown here; the error itself is logged by inThread.
      logTurn("error", { inputTokens: 0, outputTokens: 0 }, []);
      throw error;
    }
    logTurn(result.outcome, result.usage, result.toolCalls);

    if (result.outcome === "finish") {
      const draft = parseDraftInput(result.input);
      const { repo, rejected } = await chooseRepo(channel, draft.repo);
      if (!repo) {
        // No usable repo (a DM, or a default the App cannot access): ask before showing a draft.
        const text = rejected
          ? strings.askRepoAfterRefusal(rejected, await allowlist.list())
          : strings.askRepo;
        await slack.postInThread({ channel, threadTs, text });
        engaged.add(threadId);
        return;
      }
      const message = draftMessage({
        draft,
        repo,
        language: repo ? languageOf(repos, repo) : "es",
        origin: await slack.permalink(channel, threadTs),
        version: draftsIn(thread).length + 1,
        ...(rejected
          ? { note: strings.repoNotAllowedInDraft(rejected, await allowlist.list()) }
          : {}),
      });
      await slack.postInThread({ channel, threadTs, ...message });
      engaged.add(threadId);
      await supersedeOlderDrafts(channel, thread, message.metadata.event_payload.version);
      return;
    }
    if (result.outcome !== "reply") throw new Error(`model turn ended with ${result.outcome}`);
    if (result.text === "") throw new Error("model returned an empty reply");
    await slack.postInThread({ channel, threadTs, text: result.text });
    engaged.add(threadId);
  }

  /**
   * The draft's target repo, always an allowlisted one: the model's choice when the App can
   * access it (the conversation pointed there, or a revision changed it), else the channel default
   * when allowlisted, else none. `rejected` is the model's choice when the App cannot access it.
   */
  async function chooseRepo(
    channel: string,
    proposed: string,
  ): Promise<{ repo: string | undefined; rejected?: string }> {
    const wanted = proposed.trim();
    const chosen = wanted ? await allowlist.resolve(wanted) : undefined;
    if (chosen) return { repo: chosen };
    const fallback = repos.channelDefaults[channel];
    const repo = fallback ? await allowlist.resolve(fallback) : undefined;
    return wanted ? { repo, rejected: wanted } : { repo };
  }

  /**
   * The allowlisted repo this turn's research tools act on: the latest draft's repo, else the
   * channel default, else the last allowlisted `owner/name` a person wrote in the thread (how a
   * DM names its repo before the first draft). Undefined when none is allowlisted.
   */
  async function researchTarget(
    channel: string,
    thread: ThreadMessage[],
    allowed: string[],
  ): Promise<string | undefined> {
    const match = (repo: string) => allowed.find((r) => r.toLowerCase() === repo.toLowerCase());
    const latestDraft = draftsIn(thread)
      .filter((d) => d.status !== "superseded")
      .at(-1);
    const fromDraft = latestDraft?.repo ? match(latestDraft.repo) : undefined;
    if (fromDraft) return fromDraft;
    const configured = repos.channelDefaults[channel];
    const fromChannel = configured ? match(configured) : undefined;
    if (fromChannel) return fromChannel;
    for (const message of [...thread].reverse()) {
      if (message.botId !== undefined) continue;
      for (const [candidate] of Array.from(message.text.matchAll(REPO_MENTION)).reverse()) {
        const found = match(candidate);
        if (found) return found;
      }
    }
    return undefined;
  }

  /** Marks the thread's earlier open drafts superseded and removes their buttons: only the newest can be filed. */
  async function supersedeOlderDrafts(channel: string, thread: ThreadMessage[], version: number) {
    for (const message of thread) {
      const state = message.botId === botId ? readDraftState(message.metadata) : undefined;
      if (state?.status !== "draft") continue;
      const superseded: DraftState = { ...state, status: "superseded" };
      await slack.updateMessage({
        channel,
        ts: message.ts,
        text: message.text,
        blocks: closedDraftBlocks(
          superseded,
          unescapeSlack(message.text),
          strings.supersededNote(version),
        ),
        metadata: { event_type: message.metadata?.eventType ?? "", event_payload: superseded },
      });
    }
  }

  /** Runs `task` after earlier work in the same thread; on failure, logs and apologises in the thread. */
  function inThread(channel: string, threadTs: string, task: () => Promise<void>): Promise<void> {
    const threadId = key(channel, threadTs);
    return enqueue(threadId, async () => {
      try {
        await task();
      } catch (error) {
        log.error({ err: error, threadId, skill: skill.name }, "failed to handle Slack event");
        try {
          await slack.postInThread({ channel, threadTs, text: strings.genericError });
        } catch (postError) {
          log.error({ err: postError, threadId }, "failed to post error message");
        }
      }
    });
  }

  /** Answers a message addressed to the bot, in a thread under it if it is top-level. */
  function onMention(event: MentionEvent): Promise<void> {
    const threadTs = event.threadTs ?? event.ts;
    return inThread(event.channel, threadTs, async () => {
      const thread = await slack.readThread(event.channel, threadTs);
      await takeTurn(event.channel, threadTs, event, thread);
    });
  }

  return {
    onMention,

    /**
     * `/requirements <text>`: a command has no message to thread under, so the bot posts a
     * parent carrying the request (text and requester in metadata) and grills in its thread.
     * If it cannot post there (e.g. not in the channel), it tells the user privately.
     */
    async onCommand(
      command: CommandEvent,
      replyPrivately: (text: string) => Promise<void>,
    ): Promise<void> {
      let parentTs: string;
      try {
        ({ ts: parentTs } = await slack.postMessage({
          channel: command.channel,
          text: strings.commandParent(command.user, command.text),
          metadata: {
            event_type: OPENING_EVENT_TYPE,
            event_payload: { user: command.user, text: command.text },
          },
        }));
      } catch (error) {
        log.error({ err: error, channel: command.channel }, "failed to post /requirements parent");
        await replyPrivately(strings.commandCannotPost);
        return;
      }
      engaged.add(key(command.channel, parentTs));
      const opening = {
        channel: command.channel,
        ts: parentTs,
        user: command.user,
        text: command.text,
      };
      return inThread(command.channel, parentTs, async () => {
        const thread = await slack.readThread(command.channel, parentTs);
        await takeTurn(command.channel, parentTs, opening, thread);
      });
    },

    onMessage(event: MessageEvent): Promise<void> {
      const { channel, threadTs } = event;
      if (event.subtype !== undefined || event.botId !== undefined) return Promise.resolve();
      const isDm = event.channelType === "im";
      // A top-level DM starts a session, threaded under it like a mention.
      if (threadTs === undefined) return isDm ? onMention(event) : Promise.resolve();
      // app_mention fires for these too (never in DMs); let onMention answer them exactly once.
      if (!isDm && event.text.includes(`<@${botUserId}>`)) return Promise.resolve();
      return inThread(channel, threadTs, async () => {
        const thread = await slack.readThread(channel, threadTs);
        const isEngaged =
          engaged.has(key(channel, threadTs)) || thread.some((m) => m.botId === botId);
        if (!isEngaged) return;
        await takeTurn(channel, threadTs, event, thread);
      });
    },

    /** Crear: files the draft as an issue, then closes the draft and the thread. Anyone may click. */
    async onCreate(click: DraftClick): Promise<void> {
      const found = await slack.readMessage(click.channel, click.messageTs);
      if (!found || found.botId !== botId || !found.threadTs) return;
      const { threadTs } = found;
      return inThread(click.channel, threadTs, async () => {
        // Re-read inside the queue: an earlier click may have filed or cancelled it meanwhile.
        const message = await slack.readMessage(click.channel, click.messageTs);
        const state = message && readDraftState(message.metadata);
        if (!message || state?.status !== "draft") return;
        if (!state.repo) {
          await slack.postInThread({
            channel: click.channel,
            threadTs,
            text: strings.repoMissingOnCreate,
          });
          return;
        }
        // Checked at click time too: the draft's metadata may predate a change to the installation.
        const repo = await allowlist.resolve(state.repo);
        if (!repo) {
          await slack.postInThread({
            channel: click.channel,
            threadTs,
            text: strings.repoNotAllowedOnCreate(state.repo, await allowlist.list()),
          });
          return;
        }
        const body = unescapeSlack(message.text);
        await github.ensureLabel(repo, REQUIREMENTS_LABEL);
        const issue = await github.createIssue({
          repo,
          title: state.title,
          body,
          labels: [REQUIREMENTS_LABEL.name],
        });
        const filed: DraftState = { ...state, status: "filed" };
        await slack.updateMessage({
          channel: click.channel,
          ts: click.messageTs,
          text: message.text,
          blocks: closedDraftBlocks(
            filed,
            body,
            strings.filedNote(click.user, issue.url, issue.number),
          ),
          metadata: { event_type: message.metadata?.eventType ?? "", event_payload: filed },
        });
        await slack.postInThread({
          channel: click.channel,
          threadTs,
          text: strings.filedReply(issue.url, issue.number),
        });
      });
    },

    /** Revisar: asks what to change; the next message in the thread then produces an updated draft. */
    async onRevise(click: DraftClick): Promise<void> {
      const found = await slack.readMessage(click.channel, click.messageTs);
      if (!found || found.botId !== botId || !found.threadTs) return;
      const { threadTs } = found;
      return inThread(click.channel, threadTs, async () => {
        const thread = await slack.readThread(click.channel, threadTs);
        const message = thread.find((m) => m.ts === click.messageTs);
        const state = message && readDraftState(message.metadata);
        // Only the open, newest draft; and one prompt per revision, however many clicks.
        if (state?.status !== "draft" || isRevisionPending(thread, botId)) return;
        await slack.postInThread({
          channel: click.channel,
          threadTs,
          ...revisionPrompt(click.user, state.version),
        });
        engaged.add(key(click.channel, threadTs));
      });
    },

    /** Cancelar: closes the draft and the thread. Click payloads carry no metadata, so re-fetch. */
    async onCancel(click: DraftClick): Promise<void> {
      const found = await slack.readMessage(click.channel, click.messageTs);
      if (!found || found.botId !== botId || !found.threadTs) return;
      const { threadTs } = found;
      return inThread(click.channel, threadTs, async () => {
        // Re-read inside the queue: an earlier click may have closed it meanwhile.
        const message = await slack.readMessage(click.channel, click.messageTs);
        const state = message && readDraftState(message.metadata);
        if (!message || state?.status !== "draft") return;
        const cancelled: DraftState = { ...state, status: "cancelled" };
        await slack.updateMessage({
          channel: click.channel,
          ts: click.messageTs,
          // Written back exactly as Slack returned it, still escaped.
          text: message.text,
          blocks: closedDraftBlocks(
            cancelled,
            unescapeSlack(message.text),
            strings.cancelledNote(click.user),
          ),
          metadata: { event_type: message.metadata?.eventType ?? "", event_payload: cancelled },
        });
        await slack.postInThread({
          channel: click.channel,
          threadTs,
          text: strings.cancelledReply,
        });
      });
    },
  };
}

/** Applied to every filed issue; created in the repo if missing (see spec, "Metadata"). */
const REQUIREMENTS_LABEL = {
  name: "requirements",
  color: "1d76db",
  description: "Requisito redactado desde Slack",
};

/** The issue language configured for a repo (keys match case-insensitively); Spanish by default. */
function languageOf(repos: RepoSettings, repo: string): IssueLanguage {
  const key = Object.keys(repos.languages).find((k) => k.toLowerCase() === repo.toLowerCase());
  return (key && repos.languages[key]) || "es";
}

/** An `owner/name` written in a message. */
const REPO_MENTION = /[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/g;

const languageNames: Record<IssueLanguage, string> = { es: "Spanish", en: "English" };

/**
 * Tells the model which repos it may target, each with its issue language, and which one is the
 * channel's default. Stable per channel while the allowlist does not change.
 */
function repoContext(
  repos: RepoSettings,
  channel: string,
  allowed: string[],
  researchRepo: string | undefined,
): string {
  const heading = "# Target repository\n\n";
  const research = researchRepo
    ? `Your research tools act on ${researchRepo}.`
    : "You have no research tools in this conversation, since they need a target repo the GitHub App can access.";
  if (allowed.length === 0) {
    return `${heading}The GitHub App cannot access any repo yet, so no issue can be filed. Leave repo empty in the draft. ${research}`;
  }
  const list = allowed.map((r) => `- ${r} (${languageNames[languageOf(repos, r)]})`).join("\n");
  const configured = repos.channelDefaults[channel];
  const fallback = configured && allowed.find((r) => r.toLowerCase() === configured.toLowerCase());
  const choice = fallback
    ? `This channel's default repo is ${fallback}. Keep it unless the conversation is clearly about another repo from the list; then put that repo in the draft instead.`
    : "This conversation has no default repo. Before proposing the draft, settle which repo from the list the issue is for: infer it from the conversation if it is clear, otherwise ask. Put it in the draft as owner/name.";
  return `${heading}Issues can only be filed in these repos, each written in the language shown:\n${list}\n\n${choice} Never propose a repo outside the list. Write the issue (every field of the draft) in the target repo's language, whatever language the conversation is in.\n\n${research}`;
}

/** Our draft messages, rewritten so the model sees each draft's title, repo and unescaped body. */
function withDraftsSpelledOut(thread: ThreadMessage[], botId: string): ThreadMessage[] {
  return thread.map((m) => {
    const state = m.botId === botId ? readDraftState(m.metadata) : undefined;
    return state ? { ...m, text: draftForModel(state, unescapeSlack(m.text)) } : m;
  });
}

/** Our `/requirements` parents, rewritten as the request from the person who ran the command. */
function withOpeningsAsUser(thread: ThreadMessage[], botId: string): ThreadMessage[] {
  return thread.map((m) => {
    if (m.botId !== botId || m.metadata?.eventType !== OPENING_EVENT_TYPE) return m;
    const { user, text } = m.metadata.payload;
    if (typeof user !== "string" || typeof text !== "string") return m;
    return { ts: m.ts, user, text };
  });
}

/** Undoes Slack's escaping of `&`, `<` and `>` in message text. */
function unescapeSlack(text: string): string {
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

/** Slack may not return a just-posted message yet; make sure the one we are answering is there. */
function withTrigger(
  thread: ThreadMessage[],
  trigger: MentionEvent | MessageEvent,
): ThreadMessage[] {
  if (thread.some((m) => m.ts === trigger.ts)) return thread;
  const message: ThreadMessage = {
    ts: trigger.ts,
    text: trigger.text,
    ...(trigger.user ? { user: trigger.user } : {}),
  };
  // Slack ts strings compare correctly digit-run by digit-run; never parse them as floats.
  return [...thread, message].sort((a, b) => a.ts.localeCompare(b.ts, "en", { numeric: true }));
}
