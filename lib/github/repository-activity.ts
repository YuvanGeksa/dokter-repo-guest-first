/** Capture the optional account's repositories once for an async activity run. */
export function snapshotAccountRepositories<T>(account?: { repos: T[] } | null): T[] | undefined {
  return account ? [...account.repos] : undefined;
}
