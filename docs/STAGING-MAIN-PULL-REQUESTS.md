# A successful staging release opens a main PR

The `staging-pr` job in `.github/workflows/ci.yml` runs only for a push to staging,
only after the checked candidate has been promoted and its smoke checks have passed.
It opens a pull request with **base `main`, head `staging`**. Review and merging are
manual. It never approves reviews, enables auto-merge, merges a PR, or deploys to main.

Before creating the PR, the script verifies the same-repository workflow name/path,
run ID, attempt, staging SHA, completed successful required checks, candidate preparation,
and promotion jobs. Failed, skipped, cancelled, pending, duplicated or missing job evidence
blocks creation. It rechecks the live staging branch head before and after creation.
A concurrent staging update stops a stale run from reporting a successfully accepted PR.

An existing same-repository open staging-to-main PR is reused. Its human-written notes,
draft state, review and merge settings are preserved. GitHub automatically advances an
existing PR's head with staging; the required main PR checks continue to govern merging.
If main has no file changes to receive, no PR is created. Duplicate-creation races reuse
the matching existing PR; unrelated permission or API failures remain failures.

The job checks out the exact CI SHA, persists no Git credentials, installs no dependencies,
and has only `contents: read`, `actions: read`, `pull-requests: write`. It receives the
job-scoped GitHub token and no Vercel, database or application credentials. The transport
rejects redirects, bounds requests, suppresses upstream errors, and permits no write
operation except creating a PR in the reviewed repositories.

## GitHub activation

Both repositories were inspected with default workflow permission `read` and the combined
Actions PR-creation/review setting disabled. Activation needs the operator's separate
approval to enable **Allow GitHub Actions to create and approve pull requests**. GitHub
combines those capabilities in one repository setting; this code uses PR creation only.
Do not broaden default workflow permissions, change branch protection, or enable auto-merge.
This new staging job does not use or enable the older `AUTOMATIC_RELEASE_PRS` variable.

After that permission is approved, merge the checked implementation into staging. The first
successful staging release creates the main PR automatically. A failure in PR creation
fails this job and therefore the workflow: fix permissions/evidence and rerun the full
staging workflow. Run-attempt-bound release candidates cannot be reused by rerunning just
one promotion job.

Token-created PR workflows may require a maintainer to select **Approve workflows to run**
in GitHub. Approving workflow execution starts checks; it does not approve or merge the PR.
No personal access token, GitHub App credential, automatic workflow approval or automatic
merge has been introduced to bypass that platform behavior.

Find the result under **Actions → BelivrHQ Web/Backend CI → Open staging-to-main PR**.
The job prints the created/reused PR URL. The existing promotion job remains the place
for release smoke and rollback results.

Validation: `npm run release:test` includes promotion-evidence, run-attempt, event/ref,
repository-boundary, stale-head, duplicate/no-change, API privacy and workflow-permission
regressions. PR creation itself is exercised by the hosted successful staging release.

References: [Actions repository settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository),
[GitHub token behavior](https://docs.github.com/en/actions/concepts/security/github_token).
