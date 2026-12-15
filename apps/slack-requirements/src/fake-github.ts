import type { CreatedIssue, GithubClient, LabelSpec, NewIssue } from "@ai-tooling/github";

/** In-memory GithubClient for tests. Labels are tracked per repo; issues number from 1 per repo. */
export class FakeGithub implements GithubClient {
  readonly issues: Array<NewIssue & CreatedIssue> = [];
  /** Labels created through `ensureLabel`, as `repo` → specs. */
  readonly createdLabels: Array<{ repo: string; label: LabelSpec }> = [];
  private readonly labels = new Map<string, Set<string>>();

  /**
   * Repos the App installation can access (the allowlist). Defaults to the repos the tests use;
   * replace or push to change it.
   */
  installedRepos: string[] = ["acme/foody", "acme/docs"];
  /** Calls to `listRepos`, to observe caching. */
  listRepoCalls = 0;
  /** When set, the next `listRepos` throws this error. */
  failNextList: Error | undefined;

  /** When set, the next `createIssue` throws this error. */
  failNextCreate: Error | undefined;

  /** Seeds a label that already exists in the repo. */
  seedLabel(repo: string, name: string): void {
    this.labelsOf(repo).add(name);
  }

  async ensureLabel(repo: string, label: LabelSpec): Promise<void> {
    const labels = this.labelsOf(repo);
    if (labels.has(label.name)) return;
    labels.add(label.name);
    this.createdLabels.push({ repo, label });
  }

  /** Called at the start of every `createIssue`, to observe what happened before it. */
  beforeCreate: (() => void) | undefined;

  async createIssue(issue: NewIssue): Promise<CreatedIssue> {
    this.beforeCreate?.();
    if (this.failNextCreate) {
      const error = this.failNextCreate;
      this.failNextCreate = undefined;
      throw error;
    }
    // Labels missing from the repo are dropped, so a test notices a skipped ensureLabel.
    const labels = issue.labels.filter((l) => this.labelsOf(issue.repo).has(l));
    const number = this.issues.filter((i) => i.repo === issue.repo).length + 1;
    const created = { number, url: `https://github.com/${issue.repo}/issues/${number}` };
    this.issues.push({ ...issue, labels, ...created });
    return created;
  }

  async listRepos(): Promise<string[]> {
    this.listRepoCalls++;
    if (this.failNextList) {
      const error = this.failNextList;
      this.failNextList = undefined;
      throw error;
    }
    return [...this.installedRepos];
  }

  private labelsOf(repo: string): Set<string> {
    let labels = this.labels.get(repo);
    if (!labels) {
      labels = new Set();
      this.labels.set(repo, labels);
    }
    return labels;
  }
}
