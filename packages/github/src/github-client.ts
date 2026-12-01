import { App } from "@octokit/app";
import { Octokit } from "@octokit/rest";
import { parseRepo } from "./repo.js";

export interface LabelSpec {
  name: string;
  /** Hex without `#`. */
  color: string;
  description: string;
}

export interface NewIssue {
  /** `owner/name`. */
  repo: string;
  title: string;
  body: string;
  labels: string[];
}

export interface CreatedIssue {
  number: number;
  url: string;
}

/**
 * The GitHub operations the apps depend on, acting as a GitHub App installation.
 * Tests use a fake; production uses `createGithubAppClient`.
 */
export interface GithubClient {
  /** Creates the label in the repo if it does not exist; leaves an existing one untouched. */
  ensureLabel(repo: string, label: LabelSpec): Promise<void>;
  createIssue(issue: NewIssue): Promise<CreatedIssue>;
  /** Every repo (`owner/name`, as GitHub spells it) the App's installations can access: the allowlist. */
  listRepos(): Promise<string[]>;
}

export interface GithubAppCredentials {
  appId: string;
  /** PEM (PKCS#1 as GitHub downloads it, or PKCS#8), with real newlines. */
  privateKey: string;
}

/**
 * GithubClient over a GitHub App. There is no installation ID in config: each repo's
 * installation is looked up once (`GET /repos/{owner}/{repo}/installation`) and cached, so
 * a repo the App is not installed on fails there.
 */
export function createGithubAppClient(credentials: GithubAppCredentials): GithubClient {
  const app = new App({
    appId: credentials.appId,
    privateKey: credentials.privateKey,
    Octokit,
  });
  const installations = new Map<string, Promise<Octokit>>();

  function forRepo(fullName: string) {
    const ref = parseRepo(fullName);
    const key = fullName.toLowerCase();
    let octokit = installations.get(key);
    if (!octokit) {
      octokit = app.octokit
        .request("GET /repos/{owner}/{repo}/installation", { ...ref })
        .then(({ data }) => app.getInstallationOctokit(data.id));
      // Do not cache failures: the App may be installed later.
      octokit.catch(() => installations.delete(key));
      installations.set(key, octokit);
    }
    return octokit.then((client) => ({ client, ref }));
  }

  return {
    async ensureLabel(repo, label) {
      const { client, ref } = await forRepo(repo);
      try {
        await client.rest.issues.getLabel({ ...ref, name: label.name });
        return;
      } catch (error) {
        if (statusOf(error) !== 404) throw error;
      }
      try {
        await client.rest.issues.createLabel({ ...ref, ...label });
      } catch (error) {
        // 422 already_exists: someone created it in between.
        if (statusOf(error) !== 422) throw error;
      }
    },

    async createIssue(issue) {
      const { client, ref } = await forRepo(issue.repo);
      const { data } = await client.rest.issues.create({
        ...ref,
        title: issue.title,
        body: issue.body,
        labels: issue.labels,
      });
      return { number: data.number, url: data.html_url };
    },

    async listRepos() {
      // GET /app/installations, then GET /installation/repositories for each installation.
      const repos: string[] = [];
      for await (const { repository } of app.eachRepository.iterator()) {
        repos.push(repository.full_name);
      }
      return repos;
    },
  };
}

function statusOf(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}
