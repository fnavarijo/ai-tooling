import {
  type CreatedIssue,
  createResearchTools,
  type GithubClient,
  type GithubReader,
} from "@ai-tooling/github";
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
  bodyFromSlack,
  closedDraftBlocks,
  DRAFT_EVENT_TYPE,
  type DraftState,
  draftForModel,
  draftMessage,
  openDraftBlocks,
  ourDraft,
  parseDraftInput,
  proposeDraftTool,
} from "./draft.js";
import { asksForDraft, repromptToDraft } from "./force-draft.js";
import { createKeyedQueue } from "./keyed-queue.js";
import { createRepoSelection, type RepoSettings } from "./repo-selection.js";
import { isRevisionPending, repromptToRevise, revisionPrompt } from "./revision.js";
import type { SlackPort, ThreadMessage } from "./slack-port.js";
import { strings } from "./strings.js";

export type { RepoSettings } from "./repo-selection.js";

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
  /** The thread the clicked message is in, from the click payload. */
  threadTs: string;
  user: string;
}

/** A still-open draft a button was clicked on, with its thread as read in the thread's queue. */
interface OpenDraft {
  channel: string;
  threadTs: string;
  /** Who clicked. */
  user: string;
  thread: ThreadMessage[];
  message: ThreadMessage;
  state: DraftState;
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
  const selection = createRepoSelection(allowlist, repos);
  const engaged = new Set<string>();
  const enqueue = createKeyedQueue();
  const key = (channel: string, threadTs: string) => `${channel}:${threadTs}`;

  const draftsIn = (thread: ThreadMessage[]) =>
    thread.flatMap((m) => {
      const state = ourDraft(m, botId);
      return state ? [state] : [];
    });
  // `filing` closes too: a draft stuck there may already be an issue (its final update failed).
  const closing: ReadonlySet<DraftState["status"]> = new Set(["filing", "filed", "cancelled"]);
  const isClosed = (thread: ThreadMessage[]) => draftsIn(thread).some((d) => closing.has(d.status));

  /**
   * Reads the thread, asks Claude for the next reply or a draft, and posts it. In a closed
   * thread, a message `addressed` to the bot (a mention, or any reply in a DM) gets a hint to
   * start a new session instead; others get nothing.
   */
  async function takeTurn(
    channel: string,
    threadTs: string,
    trigger: MentionEvent | MessageEvent,
    thread: ThreadMessage[],
    addressed: boolean,
  ): Promise<void> {
    const threadId = key(channel, threadTs);
    if (isClosed(thread)) {
      if (addressed) {
        const text = strings.threadClosed(isDmChannel(channel));
        await slack.postInThread({ channel, threadTs, text });
      }
      return;
    }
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
    const latestDraft = draftsIn(thread)
      .filter((d) => d.status !== "superseded")
      .at(-1);
    const researchRepo = reader
      ? await selection.researchTarget(channel, thread, latestDraft?.repo)
      : undefined;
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
        system: `${skill.systemPrompt}\n${await selection.context(channel, allowed, researchRepo)}`,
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
      const { repo, rejected } = await selection.choose(channel, draft.repo);
      if (!repo) {
        // No usable repo (a DM, or a default the App cannot access): ask before showing a draft.
        const text = rejected ? strings.askRepoAfterRefusal(rejected, allowed) : strings.askRepo;
        await slack.postInThread({ channel, threadTs, text });
        engaged.add(threadId);
        return;
      }
      const message = draftMessage({
        draft,
        repo,
        language: selection.languageOf(repo),
        origin: await slack.permalink(channel, threadTs),
        version: draftsIn(thread).length + 1,
        ...(rejected ? { note: strings.repoNotAllowedInDraft(rejected, allowed) } : {}),
      });
      await slack.postInThread({ channel, threadTs, ...message });
      engaged.add(threadId);
      await supersedeOlderDrafts(channel, threadTs, thread, message.metadata.event_payload.version);
      return;
    }
    if (result.outcome !== "reply") throw new Error(`model turn ended with ${result.outcome}`);
    if (result.text === "") throw new Error("model returned an empty reply");
    await slack.postInThread({ channel, threadTs, text: result.text });
    engaged.add(threadId);
  }

  /**
   * Marks the thread's earlier open drafts superseded and removes their buttons. Best effort:
   * the buttons act only on the newest draft anyway, so a failure here is logged, not shown.
   */
  async function supersedeOlderDrafts(
    channel: string,
    threadTs: string,
    thread: ThreadMessage[],
    version: number,
  ) {
    for (const message of thread) {
      const state = ourDraft(message, botId);
      if (state?.status !== "draft") continue;
      try {
        await closeDraft(channel, message, state, "superseded", strings.supersededNote(version));
      } catch (error) {
        log.error({ err: error, threadId: key(channel, threadTs) }, "failed to supersede draft");
      }
    }
  }

  /** Rewrites a draft message as closed: new status, no buttons, a note under the preview. */
  async function closeDraft(
    channel: string,
    message: ThreadMessage,
    state: DraftState,
    status: DraftState["status"],
    note: string,
  ): Promise<void> {
    const closed: DraftState = { ...state, status };
    await slack.updateMessage({
      channel,
      ts: message.ts,
      // Written back exactly as Slack returned it, still escaped.
      text: message.text,
      blocks: closedDraftBlocks(closed, bodyFromSlack(message.text), note),
      metadata: { event_type: DRAFT_EVENT_TYPE, event_payload: closed },
    });
  }

  /** Puts a draft back to `draft` with its buttons, e.g. after filing it failed. */
  async function reopenDraft(
    channel: string,
    message: ThreadMessage,
    state: DraftState,
  ): Promise<void> {
    const open: DraftState = { ...state, status: "draft" };
    await slack.updateMessage({
      channel,
      ts: message.ts,
      text: message.text,
      blocks: openDraftBlocks(open, bodyFromSlack(message.text)),
      metadata: { event_type: DRAFT_EVENT_TYPE, event_payload: open },
    });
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

  /**
   * Shared start of every draft button: in the thread's queue (so a failed read is reported in
   * the thread), reads the thread, which also shows whether an earlier click closed the draft
   * meanwhile, and runs `handle` only for one of our drafts that is still open.
   */
  function onDraftClick(
    click: DraftClick,
    handle: (draft: OpenDraft) => Promise<void>,
  ): Promise<void> {
    const { channel, threadTs, user } = click;
    return inThread(channel, threadTs, async () => {
      const thread = await slack.readThread(channel, threadTs);
      // Only the thread's newest draft is current, whatever an older one's metadata still says
      // (marking it superseded may have failed).
      const message = thread.findLast((m) => ourDraft(m, botId) !== undefined);
      const state = message && ourDraft(message, botId);
      if (message?.ts !== click.messageTs || state?.status !== "draft") return;
      await handle({ channel, threadTs, user, thread, message, state });
    });
  }

  /** Answers a message addressed to the bot, in a thread under it if it is top-level. */
  function onMention(event: MentionEvent): Promise<void> {
    const threadTs = event.threadTs ?? event.ts;
    return inThread(event.channel, threadTs, async () => {
      const thread = await slack.readThread(event.channel, threadTs);
      await takeTurn(event.channel, threadTs, event, thread, true);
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
        await takeTurn(command.channel, parentTs, opening, thread, true);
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
        await takeTurn(channel, threadTs, event, thread, isDm);
      });
    },

    /** Crear: files the draft as an issue, then closes the draft and the thread. Anyone may click. */
    onCreate(click: DraftClick): Promise<void> {
      return onDraftClick(click, async ({ channel, threadTs, user, thread, message, state }) => {
        // Someone asked to change this draft and the change is not in yet.
        if (isRevisionPending(thread, botId)) {
          await slack.postInThread({ channel, threadTs, text: strings.answerRevisionFirst });
          return;
        }
        if (!state.repo) {
          await slack.postInThread({ channel, threadTs, text: strings.repoMissingOnCreate });
          return;
        }
        // Checked at click time too: the draft's metadata may predate a change to the installation.
        const repo = await allowlist.resolve(state.repo);
        if (!repo) {
          const text = strings.repoNotAllowedOnCreate(state.repo, await allowlist.list());
          await slack.postInThread({ channel, threadTs, text });
          return;
        }
        // Out of `draft` before GitHub is touched: no later click can file it a second time.
        await closeDraft(channel, message, state, "filing", strings.filingNote);
        let issue: CreatedIssue;
        try {
          await github.ensureLabel(repo, REQUIREMENTS_LABEL);
          issue = await github.createIssue({
            repo,
            title: state.title,
            body: bodyFromSlack(message.text),
            labels: [REQUIREMENTS_LABEL.name],
          });
        } catch (error) {
          await reopenDraft(channel, message, state);
          throw error;
        }
        try {
          const note = strings.filedNote(user, issue.url, issue.number);
          await closeDraft(channel, message, state, "filed", note);
        } catch (error) {
          // The issue exists and the draft is out of `draft`: the link below still matters most.
          log.error({ err: error, threadId: key(channel, threadTs) }, "failed to mark draft filed");
        }
        await slack.postInThread({
          channel,
          threadTs,
          text: strings.filedReply(issue.url, issue.number, isDmChannel(channel)),
        });
      });
    },

    /** Revisar: asks what to change; the next message in the thread then produces an updated draft. */
    onRevise(click: DraftClick): Promise<void> {
      return onDraftClick(click, async ({ channel, threadTs, user, thread, state }) => {
        // One prompt per revision, however many clicks.
        if (isRevisionPending(thread, botId)) return;
        await slack.postInThread({ channel, threadTs, ...revisionPrompt(user, state.version) });
        engaged.add(key(channel, threadTs));
      });
    },

    /** Cancelar: closes the draft and the thread. */
    onCancel(click: DraftClick): Promise<void> {
      return onDraftClick(click, async ({ channel, threadTs, user, message, state }) => {
        await closeDraft(channel, message, state, "cancelled", strings.cancelledNote(user));
        const text = strings.cancelledReply(isDmChannel(channel));
        await slack.postInThread({ channel, threadTs, text });
      });
    },
  };
}

/** Applied to every filed issue; created in the repo if missing (see spec, "Metadata"). */
const REQUIREMENTS_LABEL = {
  name: "requirements",
  color: "1d76db",
  description: strings.labelDescription,
};

/** Our draft messages, rewritten so the model sees each draft's title, repo and unescaped body. */
function withDraftsSpelledOut(thread: ThreadMessage[], botId: string): ThreadMessage[] {
  return thread.map((m) => {
    const state = ourDraft(m, botId);
    return state ? { ...m, text: draftForModel(state, bodyFromSlack(m.text)) } : m;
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

/**
 * True for a DM with the bot. Slack's DM channel IDs start with `D`; this covers places that
 * have no `channel_type`, such as button clicks.
 */
function isDmChannel(channel: string): boolean {
  return channel.startsWith("D");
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
