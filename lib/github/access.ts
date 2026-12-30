import "server-only";
import { ProviderError } from "@/lib/ai/providers/http";
import { gh } from "./client";

const PER_PAGE = 100;
const MAX_PAGES = 20;

type AppInstallation = {
  id: number;
  account?: { login?: string; type?: string } | null;
  target_type?: string;
  repository_selection?: "all" | "selected";
  html_url?: string;
  permissions?: Record<string, string>;
};
type InstallationList = { total_count: number; installations: AppInstallation[] };
export type InstalledAppInstallation = {
  id: number;
  accountLogin: string | null;
  accountType: string | null;
  repositorySelection: "all" | "selected" | "unknown";
  settingsUrl: string | null;
  repositoryCount: number;
  permissions: Record<string, string>;
};
export type InstalledRepository = {
  full_name: string;
  private: boolean;
  default_branch: string;
  description: string | null;
  language: string | null;
  pushed_at?: string | null;
};
type RepositoryList = { total_count: number; repositories: InstalledRepository[] };

function pageCount(total: unknown) {
  if (!Number.isSafeInteger(total) || (total as number) < 0) {
    throw new ProviderError("GitHub returned an invalid installation listing. Repository access was denied.", 503);
  }
  const pages = Math.max(1, Math.ceil((total as number) / PER_PAGE));
  if (pages > MAX_PAGES) {
    throw new ProviderError("The GitHub installation listing is too large to verify safely. Narrow the app installation to the repositories you need.", 503);
  }
  return pages;
}

/**
 * Lists every repository exposed by every GitHub App installation visible to
 * this user token. Fail closed when any page cannot be retrieved.
 */
function trustedInstallationSettingsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
    if (!/\/(?:organizations\/[^/]+\/)?settings\/installations\/\d+\/?$/.test(url.pathname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export async function listInstalledRepositories(token: string): Promise<{
  installationCount: number;
  installations: InstalledAppInstallation[];
  repositories: InstalledRepository[];
}> {
  const first = await gh(token, `/user/installations?per_page=${PER_PAGE}&page=1`) as InstallationList;
  if (!Array.isArray(first?.installations)) {
    throw new ProviderError("Could not load GitHub App installations. Repository access was denied.", 503);
  }

  const installations = [...first.installations];
  const installationPages = pageCount(first.total_count);
  for (let page = 2; page <= installationPages; page++) {
    const next = await gh(token, `/user/installations?per_page=${PER_PAGE}&page=${page}`) as InstallationList;
    if (!Array.isArray(next?.installations)) {
      throw new ProviderError("Could not load all GitHub App installations. Repository access was denied.", 503);
    }
    installations.push(...next.installations);
  }

  const repositories: InstalledRepository[] = [];
  const repositoriesByInstallation = new Map<number, InstalledRepository[]>();
  const installationIds = installations.map((installation) => {
    if (!Number.isSafeInteger(installation?.id) || installation.id <= 0) {
      throw new ProviderError("GitHub returned an invalid installation identifier. Repository access was denied.", 503);
    }
    return installation.id;
  });

  // Bound concurrency to avoid flooding GitHub for users with many installations.
  for (let offset = 0; offset < installationIds.length; offset += 5) {
    const batch = installationIds.slice(offset, offset + 5);
    const results = await Promise.all(batch.map(async (installationId) => {
      const path = `/user/installations/${installationId}/repositories`;
      const firstPage = await gh(token, `${path}?per_page=${PER_PAGE}&page=1`) as RepositoryList;
      if (!Array.isArray(firstPage?.repositories)) {
        throw new ProviderError("Could not load repositories in a GitHub App installation. Access was denied.", 503);
      }
      const items = [...firstPage.repositories];
      const pages = pageCount(firstPage.total_count);
      for (let page = 2; page <= pages; page++) {
        const next = await gh(token, `${path}?per_page=${PER_PAGE}&page=${page}`) as RepositoryList;
        if (!Array.isArray(next?.repositories)) {
          throw new ProviderError("Could not load all repositories in a GitHub App installation. Access was denied.", 503);
        }
        items.push(...next.repositories);
      }
      return { installationId, items };
    }));
    for (const result of results) {
      repositoriesByInstallation.set(result.installationId, result.items);
      repositories.push(...result.items);
    }
  }

  const unique = new Map<string, InstalledRepository>();
  for (const repository of repositories) {
    if (typeof repository?.full_name !== "string" || !repository.full_name.includes("/")) {
      throw new ProviderError("GitHub returned an invalid repository listing. Access was denied.", 503);
    }
    unique.set(repository.full_name.toLowerCase(), repository);
  }
  const installationDetails: InstalledAppInstallation[] = installations.map((installation) => {
    const permissions = installation.permissions && typeof installation.permissions === "object"
      ? Object.fromEntries(Object.entries(installation.permissions).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : {};
    return {
      id: installation.id,
      accountLogin: typeof installation.account?.login === "string" ? installation.account.login : null,
      accountType: typeof installation.account?.type === "string"
        ? installation.account.type
        : typeof installation.target_type === "string" ? installation.target_type : null,
      repositorySelection: installation.repository_selection === "all" || installation.repository_selection === "selected"
        ? installation.repository_selection
        : "unknown",
      settingsUrl: trustedInstallationSettingsUrl(installation.html_url),
      repositoryCount: repositoriesByInstallation.get(installation.id)?.length ?? 0,
      permissions,
    };
  });

  return {
    installationCount: installationIds.length,
    installations: installationDetails,
    repositories: [...unique.values()].sort((a, b) => a.full_name.localeCompare(b.full_name)),
  };
}

/**
 * Verifies that the requested repo is included in an installation visible to
 * the authenticated GitHub App user token. Repository visibility alone is not
 * treated as authorization. Fail closed if pagination cannot be completed.
 */
export async function hasInstalledRepositoryAccess(token: string, repo: string): Promise<boolean> {
  const first = await gh(token, `/user/installations?per_page=${PER_PAGE}&page=1`) as InstallationList;
  if (!Array.isArray(first?.installations)) {
    throw new ProviderError("Could not verify GitHub App installations. Repository access was denied.", 503);
  }

  const installations = [...first.installations];
  const installationPages = pageCount(first.total_count);
  for (let page = 2; page <= installationPages; page++) {
    const next = await gh(token, `/user/installations?per_page=${PER_PAGE}&page=${page}`) as InstallationList;
    if (!Array.isArray(next?.installations)) {
      throw new ProviderError("Could not verify GitHub App installations. Repository access was denied.", 503);
    }
    installations.push(...next.installations);
  }

  const expected = repo.toLowerCase();
  for (const installation of installations) {
    if (!Number.isSafeInteger(installation?.id) || installation.id <= 0) {
      throw new ProviderError("GitHub returned an invalid installation identifier. Repository access was denied.", 503);
    }
    const path = `/user/installations/${installation.id}/repositories`;
    const firstPage = await gh(token, `${path}?per_page=${PER_PAGE}&page=1`) as RepositoryList;
    if (!Array.isArray(firstPage?.repositories)) {
      throw new ProviderError("Could not verify repositories in the GitHub App installation. Access was denied.", 503);
    }
    if (firstPage.repositories.some((item) => item.full_name?.toLowerCase() === expected)) return true;

    const pages = pageCount(firstPage.total_count);
    for (let page = 2; page <= pages; page++) {
      const next = await gh(token, `${path}?per_page=${PER_PAGE}&page=${page}`) as RepositoryList;
      if (!Array.isArray(next?.repositories)) {
        throw new ProviderError("Could not verify repositories in the GitHub App installation. Access was denied.", 503);
      }
      if (next.repositories.some((item) => item.full_name?.toLowerCase() === expected)) return true;
    }
  }
  return false;
}
