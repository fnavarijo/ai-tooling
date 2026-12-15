import { App } from "@octokit/app";
import { Octokit } from "@octokit/rest";
import type { GithubAppCredentials } from "./github-client.js";
import { parseRepo, type RepoRef, repoKey } from "./repo.js";

/**
 * The App's installations, shared by the write client and the read-only reader (each builds its
 * own, so the reader holds no object the writer uses). There is no installation ID in config:
 *
 * - `listRepos` is the allowlist: every repo the App's installations can access
 *   (`GET /app/installations`, then `GET /installation/repositories` per installation).
 * - `forRepo` resolves one repo to an installation client: looked up once
 *   (`GET /repos/{owner}/{repo}/installation`) and cached, so a repo the App is not installed
 *   on fails there.
 */
export function createInstallations(credentials: GithubAppCredentials) {
  const app = new App({ appId: credentials.appId, privateKey: credentials.privateKey, Octokit });
  const installations = new Map<string, Promise<Octokit>>();

  function forRepo(fullName: string): Promise<{ client: Octokit; ref: RepoRef }> {
    const ref = parseRepo(fullName);
    const key = repoKey(fullName);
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

  async function listRepos(): Promise<string[]> {
    const repos: string[] = [];
    for await (const { repository } of app.eachRepository.iterator()) {
      repos.push(repository.full_name);
    }
    return repos;
  }

  return { forRepo, listRepos };
}

export function statusOf(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}
