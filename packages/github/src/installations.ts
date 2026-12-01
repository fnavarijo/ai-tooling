import { App } from "@octokit/app";
import { Octokit } from "@octokit/rest";
import type { GithubAppCredentials } from "./github-client.js";
import { parseRepo, type RepoRef } from "./repo.js";

/**
 * Resolves a repo to an installation client. There is no installation ID in config: each
 * repo's installation is looked up once (`GET /repos/{owner}/{repo}/installation`) and cached,
 * so a repo the App is not installed on fails there. Same lookup as `createGithubAppClient`,
 * kept separate so the read-only reader shares no client object with the writer.
 */
export function createInstallationResolver(credentials: GithubAppCredentials) {
  const app = new App({ appId: credentials.appId, privateKey: credentials.privateKey, Octokit });
  const installations = new Map<string, Promise<Octokit>>();

  return function forRepo(fullName: string): Promise<{ client: Octokit; ref: RepoRef }> {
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
  };
}

export function statusOf(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}
