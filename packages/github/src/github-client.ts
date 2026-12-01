import { createInstallations, statusOf } from "./installations.js";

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

/** GithubClient over a GitHub App; installations are resolved as in `createInstallations`. */
export function createGithubAppClient(credentials: GithubAppCredentials): GithubClient {
  const { forRepo, listRepos } = createInstallations(credentials);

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

    listRepos,
  };
}
