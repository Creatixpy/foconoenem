# Contributing to AprovIA

## Local setup

Follow the [development setup](README.md#desenvolvimento-local). Use test accounts
and controlled data. Keep `.env.local` private and follow the
[vulnerability reporting policy](SECURITY.md#reporting-a-vulnerability).

Trace affected [pages](app/) and [Route Handlers](app/api/) to their
[shared contracts](lib/contracts/). Cover changed behavior with focused regressions,
especially for authorization and persistence.

## Validation

| Change | Local checks |
| --- | --- |
| Documentation only | Check Markdown, links, anchors, paths and commands. Run `git diff --check` and inspect ignored documents directly. |
| Application behavior | Run focused tests and exercise the affected flow. For nontrivial essay, quiz or OCR changes, run `npm run test:systems`, `npm run lint`, `npm run build` and the relevant [manual QA](#manual-qa-by-area). |
| Quiz catalog or issuance | Use fictional fixtures. Check [source review and rollout](docs/questoes.md), run `npm run test:database` for SQL changes and use `npm run quiz:benchmark` for selection or generation changes. Both require Docker and share a test port. Run them separately. |
| Configuration or file generation | Run `npm run build`. Review changes to `public/sitemap.xml` and `public/robots.txt` before including them. |
| Publication safeguards | Run `npm run test:security` and the affected verification commands against the intended content. |

**Before opening a pull request**, run all five checks, even for documentation changes.

```sh
npm run lint
npm run build
npm run test:security
npm run verify:open-source
npm run verify:history-clean
```

The [CI workflow](.github/workflows/public-security.yml) runs only the security
suite and both verifiers on pushes, pull requests and manual runs.

In the PR, describe the change, any migrations and their rollout order. Report
commands, results and incomplete checks. Distinguish [mocked tests](tests/systems/)
and successful builds from verified database, provider or deployment behavior.

## Manual QA by area

Exercise the relevant cases with configured test services. For interface changes,
check mobile layouts, keyboard navigation, focus and accessible error messages.

| Area | Behaviors to verify |
| --- | --- |
| Authentication | Registration, sign-in, callback origin, session refresh and password recovery. |
| Account | Profile edits, recent results and empty history versus failed requests. For deletion, verify password confirmation and removal of app-owned data before the Auth user on a disposable account. |
| Essay | Theme ownership, input limits, off-topic feedback and retries with the same `submissionId`. Draft restoration, discard, user isolation, session expiry and explicit logout. |
| OCR | Image preparation, unreadable input, retries after throttling or network failure and confirmation before replacing text. |
| Quiz | Check the 10- and 50-question flows, attribution, Free reuse, fresh Max exercises and source shortages. Cover keyboard controls, jumps to blanks, hidden keys, same-tab recovery without automatic POST, identical PATCH retries, 404/410 recovery, older attempts, scores and account totals. |
| Study access | Free opening and closing times, valid and expired Max access, rate limits and API replays outside operating hours. |
| News | Empty results, errors, stale responses, URL history, pagination retries, deduplication, missing related content and denied clipboard access. Admin authorization, import, moderation and highlights when affected. |
| Stripe | In test mode, verify both checkouts, one-time trial eligibility, the portal and status refresh. Check invalid signatures and duplicate events at `/api/doacao/webhook` for both donations and subscriptions. |

## Database changes

Add a new SQL migration under [supabase/migrations/](supabase/migrations/) and
keep [generated types](types/supabase.ts) aligned. Preserve applied history,
row-level security, minimal grants and result snapshots. Verify compatibility
on a [test database](README.md#banco-de-dados) before rolling out dependent code.

Remote migrations require explicit authorization. Never reset production, rewrite
its migration history or use `migration repair` there.

## Publication

Check the [local hooks](SECURITY.md#local-hooks) and follow the
[publication safeguards](SECURITY.md#publication-checks). A failed history check
blocks publication of that history. Never bypass it. History rewrites require
[explicit incident authorization](SECURITY.md#responding-to-an-exposure).

The public export reads the **Git index**. An unstaged edit or deletion leaves
the previous version in the export. Review `git diff --cached` and run
`git diff --cached --check`. Repeat the verifiers if their inputs change.

Choose a new destination outside the repository for a local export.

```sh
npm run release:public-tree -- ../aprovia-public-release
```

The exporter verifies the tree and index, rejects private paths and symlinks,
and refuses existing destinations. It excludes untracked files and unstaged
changes. Exporting does not publish anything or certify the source history.
