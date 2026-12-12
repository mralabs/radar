/**
 * Research API Clients
 *
 * Fetch-based clients for GitHub, PyPI, and NPM.
 */

export { fetchJson, fetchText } from './client.ts'
export { HttpError } from './client.ts'
export type { FetchOptions } from './client.ts'

export {
  GITHUB_API,
  getAuthOptions,
  getGitHubVersion,
  getGitHubReleases,
  getGitHubReleasesSince,
  getGitHubCommits,
  getGitHubCommitsSince,
  getGitHubFileText,
  getRepoFileWithoutApi,
  getCommitsWithoutApi,
  setGitTransport,
  pickLatestTag,
  describeApiError,
  getLatestTagSha,
  extractGitHubRepo,
  getGitHubRateLimit,
  setGitHubToken
} from './github.ts'
export type { GitTransport, GitAnchor, TagPick, CommitsWithoutApi } from './github.ts'
export { getPyPIVersion, getPyPIRepoUrl } from './pypi.ts'
export { getNPMVersion, getNPMRepoUrl } from './npm.ts'
export { getNuGetVersion, getNuGetRepoUrl } from './nuget.ts'
export { getWebVersion } from './web.ts'
