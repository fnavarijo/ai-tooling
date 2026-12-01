export interface RepoRef {
  owner: string;
  repo: string;
}

const REPO_PATTERN = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

/** Splits `owner/name`; throws on anything else, so a malformed repo never reaches GitHub. */
export function parseRepo(fullName: string): RepoRef {
  const match = REPO_PATTERN.exec(fullName);
  if (!match?.[1] || !match[2])
    throw new Error(`repo must be owner/name, got ${JSON.stringify(fullName)}`);
  return { owner: match[1], repo: match[2] };
}
