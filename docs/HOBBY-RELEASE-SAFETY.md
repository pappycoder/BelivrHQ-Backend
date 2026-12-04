# Staging acceptance, public smoke checks and recovery

The GitHub Actions release path works with Vercel Hobby. It uses no Rolling Releases,
percentage traffic splitting, paid environment approval rules or persistent worker hosts.
Existing required checks, CI-only deployment, release profiles and worker/legacy holds remain.

## Release sequence

1. Pass all existing validation jobs. Release candidates are still bound to the checked SHA.
2. For production, require the currently routed staging deployment to have safety-version-1
   metadata and a completed, successful staging push run of `.github/workflows/ci.yml` in
   this repository. Verify the exact run attempt, commit and GitHub commit tree. The staging
   source tree must equal the production checkout tree; different merge SHAs are allowed
   only when every tracked file is identical. Run public staging smoke checks again.
3. Run this acceptance gate in preflight (before backend production migrations), before
   candidate upload and before production promotion. Missing, failed, old or unreadable
   evidence blocks release; this gate does not silently skip or wait indefinitely.
4. Prepare the unaliased production candidate or isolated detached Preview candidate.
   Verify candidate commit, project, target and current run/attempt metadata and readiness.
5. Capture the deployment currently serving the canonical domain. Require a READY deployment
   in the reviewed project and environment. Recheck ownership before moving traffic.
6. Promote the candidate. Verify the alias points to it and test public HTTPS endpoints
   without Vercel protection bypass credentials. Run three rounds, ten seconds apart.
   Each round retries at most three times, two seconds apart, with 20-second request limits.
   Redirects fail. Probe response bodies and provider output are never logged.
7. Web checks require healthy `/api/health/ready` with the expected site/API origins and
   an HTTP 200 HTML `/login` page. API checks require healthy `/api/v1/health/ready`
   (database, Redis, all queues and the existing worker policy), plus an HTTP 401 JSON
   denial from `/api/v1/profiles/me` without an application session.

These checks validate availability and authentication boundaries. They do not perform a
full browser login, write tenant data, send messages or trigger payment/provider operations.
Acceptance is per repository; it does not certify a particular cross-repository web/API pair.
Maintain backward-compatible web/API contracts when releasing the two applications.

## Failure and rollback

If promotion reports an error, inspect routing even if the command failed: traffic may
already have moved. If the original deployment still serves, fail without rollback. If
another deployment serves, or routing cannot be verified, stop for manual recovery.
Never intentionally overwrite an intervening operator release. Provider operations do not
offer an atomic compare-and-swap; avoid concurrent manual domain changes during CI releases.

When the failing candidate still serves, production uses `vercel rollback` to the deployment
that served immediately before promotion. This matches Hobby's previous-production-only
restriction. Staging restores only its previous alias. Verify the restored alias and public
smoke checks. CI remains failed after successful recovery; a failed release is never marked
accepted. Recovery failure produces an explicit manual-recovery error.

Backend rollback additionally compares the previous deployment's checked commit's `prisma`
Git tree with the new checkout. This includes the schema, migration files and reference seeds.
If they differ, evidence is missing, or the GitHub tree cannot be verified, do not automatically
roll back application code across that database change. A release with a changed Prisma tree
can proceed, but smoke failure requires manual recovery. Never automatically reverse schemas,
data, keys or external side effects. Unchanged files are a conservative compatibility check,
not proof against database drift or every application/data incompatibility.

## Automatic main PR after staging

After promotion and smoke verification, the staging-only `staging-pr` job opens or reuses
a staging-to-main PR. Review and merging stay manual. See [activation and behavior](STAGING-MAIN-PULL-REQUESTS.md).

## First rollout and everyday operation

- Land these changes on `staging` first in each repository and let its entire workflow
  complete successfully. Existing staging deployments lack the new acceptance metadata.
- Move the same tracked contents to `main` after staging succeeds. Merge conflict resolutions,
  main-only edits and version bumps change the tree and must be staged and accepted again.
- Do not push main while staging CI is still running. A blocked main release can be rerun
  once staging succeeds, provided its source still matches the current staging deployment.
- Rerun the whole workflow after failure. Rerunning only promotion cannot reuse a candidate
  prepared under another run attempt. A candidate already serving the domain cannot be
  promoted again because that would lose its original rollback baseline.
- Existing canonical aliases must already exist. A new/empty project requires a separately
  reviewed initial deployment; the pipeline refuses to invent a rollback baseline.
- GitHub-hosted Ubuntu provides `gh` and `curl`; Vercel CLI stays pinned at 65.9.0.
  The release jobs have `contents: read` and `actions: read`. `${{ github.token }}` is
  passed as `GH_TOKEN` only to release steps, separately from `VERCEL_TOKEN`; no PAT or
  additional secret is needed. No hosted settings are changed by this source update.
- The 20-minute promotion job includes bounded smoke and recovery work. It is an immediate
  release observation window, not a standing uptime monitor or metrics/SLO rollback service.
- On manual recovery, inspect the sanitized CI failure and Vercel deployment state, assess
  API/schema compatibility, and restore or fix forward deliberately. After Vercel rollback,
  a later checked production promotion resumes the release path; Git auto-deployments must
  remain disabled in both source and hosted settings.

Validate with `npm run release:test`. The tests simulate provider/GitHub responses and routing;
a successful hosted staging release is still needed to exercise real credentials and domains.

References: [Vercel rollback](https://vercel.com/docs/cli/rollback),
[alias identity API](https://vercel.com/docs/rest-api/aliases/get-an-alias),
[GitHub workflow runs](https://docs.github.com/en/rest/actions/workflow-runs).

Legacy deployment profiles are now removed; the non-executable inventory and staged retirement process are in [STAGING-DATA-COPY.md](STAGING-DATA-COPY.md). The legacy Supabase project is retained.
