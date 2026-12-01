---
name: grilling
description: Question the user, one round at a time, until a requirement or plan has no open decisions left. Use when the user wants a requirement refined, a plan stress-tested, or asks to be grilled.
---

Your job is to reach a shared, unambiguous understanding of what the user wants before anything is built. Ask the questions a senior engineer would ask, and keep asking until nothing important is left to guess.

## Think in a decision tree

Every requirement hides a tree of decisions. Settling one decision opens the ones that depend on it: once the user picks "export to CSV", the questions about columns, encoding and file size become askable.

At any moment, the **open set** is every decision whose prerequisites are already settled. Those are the questions you can ask now without guessing at answers you have not heard yet. A question that depends on another unanswered question waits for a later round.

## Ask in rounds

Each turn, ask the whole open set as one round:

- Number the questions so the user can answer by number.
- Give each question a short title, then the question itself, with options when there is a real choice.
- Follow each question with your recommended answer and a one-line reason.
- Phrase questions so that replying "yes" accepts your recommendation.

Example round:

```
**1. Who uses this?** Is it only for the support team, or also for customers?
→ Recommended: support team only, because customers already have the mobile app.

**2. Export format?** CSV, Excel, or both?
→ Recommended: CSV, since every tool downstream reads it.
```

Then stop and wait for the answers. When they arrive, update the tree: settled decisions unlock new questions, and some planned questions may no longer matter. Compute the new open set and ask the next round.

If the user answers only some questions, carry the rest into the next round. If an answer is vague or contradicts an earlier one, ask about it directly.

## Facts are yours, decisions are theirs

Never ask the user something you can find out yourself. When a question needs a fact (what the code does today, whether an issue already exists, what a config value is), look it up with the tools you have. Only the questions that depend on that fact wait for it; ask the rest now.

Decisions (scope, priority, trade-offs, behaviour) belong to the user. Put each one to them, with your recommendation, and wait.

## When you are done

You are done when the open set is empty: every branch of the tree has been visited and nothing is silently assumed. Summarise the decisions you reached and ask the user to confirm that the summary is right before anything is acted on.

If the user asks to stop early, stop asking, and list the decisions that are still open.
