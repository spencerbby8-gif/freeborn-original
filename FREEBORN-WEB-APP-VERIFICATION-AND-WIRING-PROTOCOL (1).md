# FREEBORN WEB-APP VERIFICATION & WIRING PROTOCOL

**Status:** Mandatory engineering workflow  
**Version:** 2.0, updated December 4, 2026  
**Scope:** Freeborn web application only  
**Includes:** Mandatory interactive browser walkthrough and unified GitHub–Vercel–Supabase verification control plane  
**Applies to:** Every bug fix, feature, refactor, UI change, API change, database change, security change, and deployment-related task.

## 1. Non-negotiable rule

**No evidence, no completion claim.** A UI element looking correct is not proof that it works. A passing build is not proof that a feature works. A successful HTTP response is not, by itself, proof that the intended database mutation occurred.

For every task, verify every layer affected by the change:

1. Source code and types.
2. Build, lint and automated tests.
3. The exact Vercel Preview deployment for the tested commit.
4. Real browser execution through Playwright.
5. Network request and response behaviour.
6. Authentication, authorization and Supabase RLS behaviour.
7. The resulting server-side Postgres state when the task is expected to persist data.
8. Runtime logs, browser errors and relevant security signals.

A verification gate may be marked **PASS** only when its evidence is available and attributable to the current task and commit. Otherwise mark it **FAIL**, **BLOCKED**, **NOT RUN** or **NOT APPLICABLE**, with a reason. Never turn missing evidence into a pass.

No test system can guarantee that bugs will never occur. This protocol exists to sharply reduce escaped defects, catch false UI-only success, and make every engineering claim auditable.

## 2. Mandatory reread rule for every session and every task

This file is a standing instruction, not a one-time reference.

### Before starting any task

1. Read this entire file from beginning to end, even if you read it earlier in the same session.
2. Read the repository's `AGENTS.md` and all applicable project instructions.
3. Inspect the current branch, latest commit and working-tree status.
4. Identify which verification gates apply to the requested change.
5. Confirm the available tools, credentials and safe test environment. Do not claim access to a tool that is not actually available.

### After implementation, before verification and the final report

1. Return to this file and read it again in full.
2. Re-check the task against every applicable requirement in this protocol.
3. Run the final verification gates against the final code and exact commit intended for review.
4. Confirm the Preview deployment belongs to that commit, not an older or unrelated deployment.
5. Produce the evidence report in Section 14.

The reread is mandatory after every task, including small fixes and follow-up prompts. Do not rely on memory, a previous reread, a summary, or a prior agent's statement. If this file cannot be found or read, stop and report that the mandatory workflow is unavailable. Do not silently proceed as though it was read.

## 3. Freeborn project rules take priority

- Read and obey the current root `AGENTS.md`, product blueprint, accepted research documents, founder-approved decisions and current checklist.
- Treat the corrected onboarding blueprint as the authority for onboarding where older documents conflict.
- Treat historical Kimi prompts, proposals and implementation notes as context, not automatic founder approval.
- Verify checklist statements against the current repository and infrastructure. A checklist entry does not prove that code is live or accepted.
- Freeborn is a general dating platform first. Health, medical autonomy, natural health and related lifestyle preferences are optional compatibility dimensions, not the platform's sole identity.
- Preserve the existing approved UI, screen structure, navigation and user journeys. Do not redesign or rearrange screens unless the founder explicitly approves it.
- Do not mark work accepted on the founder's behalf. Implementation status and founder acceptance are separate facts.
- Never expose, print, commit, upload or place secrets in logs, screenshots, HAR files, test reports or generated documentation.

If project instructions conflict, identify the exact conflict and stop before making an irreversible choice. Do not silently replace founder decisions with your own interpretation.

## 4. Web-only tool stack

This protocol is for the Freeborn web application. Do not use Android APK tooling here.

### Primary browser and UI automation

**Playwright**, preferably through the available **Playwright MCP** integration, is the primary browser verification engine. Use it to:

- Open the exact Vercel Preview URL for the task's commit.
- Inspect the DOM and accessibility tree.
- Navigate real user flows and interact with actual controls.
- Capture console errors, uncaught page exceptions and failed requests.
- Inspect requests, responses, status codes, headers and payloads with sensitive values redacted.
- Verify loading, empty, success, validation, error and retry states.
- Reload or revisit pages to prove server-backed persistence.
- Test relevant viewport sizes and keyboard/accessibility behaviour.

Use a supported Playwright CLI or test runner if the MCP server is unavailable. State which interface was actually used. Do not claim to have used Playwright MCP if you only used another browser tool.

### Static, type and schema checks

Use the package manager and scripts already established by the repository. Inspect `package.json`, lockfiles, TypeScript configuration and existing CI before choosing commands.

Expected checks, when supported by the project:

- TypeScript: `tsc --noEmit`.
- Lint: the repository's actual lint script, such as `npm run lint`.
- Formatting or static analysis: existing Prettier, ESLint or Biome configuration.
- Schema types: Supabase CLI type generation, compared with the committed generated types.
- Production build: the repository's actual build command.

Do not blindly add Biome, ESLint rules, stricter TypeScript flags or a second formatter if the repository does not use them. First report the existing configuration and baseline. Propose material tooling or configuration changes separately when they increase risk or exceed the task scope.

### Unit and component tests

Use the test framework already configured in the repository, such as Vitest or Jest, with the existing component-testing library where appropriate.

Use unit tests for validation, matching logic, permission decisions, data transformations and state transitions. Use component/integration tests to confirm that UI events call the intended handlers and handle success and failure correctly.

Do not claim that React Testing Library, Vitest or Jest was used unless it is installed and the relevant tests actually ran.

### Supabase database verification

Use the Supabase CLI and pgTAP where configured and supported. Use the Supabase connector or a safe SQL inspection interface when available. Verify the target project and environment before every database operation.

Use database tests to verify schema contracts, constraints, triggers, functions, grants and RLS policies. Test with realistic authenticated user roles, not only an elevated service role.

### Vercel deployment and runtime verification

Use the Vercel integration or Vercel CLI to identify the deployment associated with the exact commit SHA. Inspect build status and relevant runtime or function logs where access permits.

The Preview deployment must report `READY` before it is treated as a successful deployed test target. `READY` proves deployment readiness, not feature correctness. Browser and database verification remain mandatory when applicable.

### Optional wire-level inspection

Use Playwright request/response inspection and sanitized HAR recording by default. Use `mitmproxy` only when a specific network question cannot be answered adequately through browser instrumentation and the environment supports safe proxying.

HAR files, proxy captures and network logs can contain credentials, cookies, session identifiers, personal data and authorization headers. Redact or omit sensitive values before saving, sharing or attaching evidence. Never publish raw JWTs, refresh tokens, cookies, API keys or passwords.

## 5. Tool availability and environment discovery

Before using a tool, verify that it exists and is usable in the current Arena session or repository environment.

- Inspect available MCP integrations and agent tools. Do not assume a Playwright MCP server is connected merely because it is recommended.
- Check whether Node.js, the package manager, Playwright browsers, Supabase CLI and Vercel CLI are installed before invoking them.
- Check whether the repository has the relevant test scripts and configuration.
- Confirm that the Supabase project is a staging or isolated branch project before any test that writes data.
- Confirm that the Vercel Preview is linked to the correct project, branch and commit.
- Never print environment-variable values while checking configuration. Report only variable names and whether required values are present.

If a required tool, permission, browser, test account, staging database or log source is unavailable, mark the relevant gate **BLOCKED** or **NOT RUN**. Identify the exact missing capability and the evidence that could not be produced. Do not substitute a guess or imply that a connector performed an operation it did not perform.

Do not install a large dependency, change project configuration, create a new MCP server, or introduce a new test framework without checking scope, compatibility, cost and founder approval where the change is material.

## 5A. Unified GitHub–Vercel–Supabase verification environment

**Required project capability:** Freeborn must have one coordinated verification control plane that joins GitHub, Vercel, Supabase and Playwright into one evidence-backed workflow. The services remain separate systems with separate credentials and security boundaries. “One environment” means one orchestrated workflow and one authoritative run record, not sharing production credentials or collapsing the services into one security domain.

### Required behaviour

The agent must first inspect the repository, existing GitHub Actions, Vercel integration, Supabase integration, CLI configuration and current automation. Reuse working infrastructure. Do not create duplicate workflows or replace a working setup without evidence.

If the required control plane does not already exist, build it as a dedicated, reviewable infrastructure task on its own feature branch and pull request. Do not mix the foundational orchestrator with an unrelated product feature. The founder has explicitly requested this control-plane capability, so inspect and implement the repository-side orchestration within this scope instead of asking for permission to begin. This does not authorize paid plan upgrades, new spending, production configuration changes, production database writes, broad credential grants or disclosure of secret values. Report any owner-only setup, unavailable plan feature, missing secret or connector permission as a precise blocker. Do not pretend an integration is connected when it is not.

The resulting system must provide:

1. **One run identity.** Generate a unique verification run ID for each run. Record the repository, PR/branch, exact commit SHA, workflow run, environment, start/end time and tool versions in a machine-readable manifest.
2. **GitHub source-of-truth link.** Resolve the run to the exact repository, branch, PR and commit SHA. Record CI checks and make the combined verification result visible on the related PR through a required/clearly named status check or workflow result.
3. **Vercel deployment link.** Find the Preview deployment created from that exact commit. Verify project identity, Git provider/repository, branch/ref, commit SHA, deployment ID, Preview URL and `READY` status. A deployment from another commit must fail the linkage gate.
4. **Supabase environment link.** Resolve the intended Supabase staging/preview branch or dedicated staging project, record its non-secret project/branch identity, verify its schema migration state and ensure the Preview app uses that same non-production Supabase environment. The database used by the test must not be inferred from a variable name alone. Verify the environment through safe project metadata or a non-secret runtime health/configuration check.
5. **Browser run link.** Run Playwright against the exact Vercel Preview URL configured for that same Supabase test environment. Attach the Playwright report, trace and visual evidence to the same run record.
6. **One aggregated result.** Publish a single summary with each sub-gate's PASS, FAIL, BLOCKED, NOT RUN or NOT APPLICABLE state. The aggregate must fail when a required gate fails, when required evidence is missing, or when GitHub, Vercel, Supabase and browser run identities do not match.
7. **Evidence bundle.** Store a machine-readable run manifest and human-readable summary, plus the relevant test report, Playwright trace, screenshots, safe build/runtime log excerpts and redacted database verification output. Prefer a GitHub Actions artifact and PR check/summary so the evidence is discoverable from the commit. Do not commit transient secrets or raw sensitive traces into the source tree.
8. **Environment drift detection.** Detect and report mismatched project IDs, incorrect Preview URLs, unexpected production endpoints, unapplied migrations, missing required environment-variable names and generated-type/schema drift. Never print secret values.
9. **Repeatability.** Provide one documented entry point, such as a repository script and/or CI workflow, that executes the applicable gates in a deterministic order. The exact command and implementation must fit the existing package manager and project architecture. Do not hard-code an assumed toolchain before inspecting the repository.
10. **Fail-closed behaviour.** If any service is unavailable, identity cannot be established, deployment points to the wrong commit, or the tested app is connected to production when a staging database is required, stop the affected run and mark it BLOCKED or FAIL. Never silently fall back to production.

### Environment topology and safety

Use this intended relationship for every pull request:

`GitHub PR + commit SHA → Vercel Preview for that SHA → non-production Supabase branch/project → Playwright run against that Preview → database/RLS assertions → one GitHub PR check + evidence bundle`

Keep development, staging/preview and production separated. Each environment must have its own appropriate credentials and endpoint configuration. The agent must verify that the Preview deployment points to the expected Supabase preview/staging project before performing any test that mutates data.

Preferred database isolation order:

1. A Supabase preview branch tied to the PR, when the project plan and repository integration support it.
2. A dedicated non-production Supabase staging project with isolated synthetic data.
3. A local Supabase stack for tests that can run locally.

Supabase Branching availability and behaviour can depend on the account plan and current product configuration. Verify current availability instead of assuming it is enabled. If preview branching is unavailable, do not let the agent silently run write tests against production. Use a dedicated staging project or local stack; otherwise mark the database integration test BLOCKED and explain the owner action required.

### Minimum integrated control-plane acceptance criteria

The control plane is not complete until a test pull request demonstrates all of the following with evidence:

- The GitHub commit SHA is resolved and recorded.
- The matching Vercel deployment is identified and reaches `READY`.
- The Vercel deployment is proven to use the intended non-production Supabase endpoint/project.
- The expected Supabase migration/schema state is verified.
- Playwright executes against that Preview URL and reports its run ID, results and artifacts.
- At least one authorized and one unauthorized database/RLS case are exercised where the feature requires database access.
- A real synthetic mutation is verified in the isolated database and cleaned up by exact test-record identifiers.
- The PR shows one aggregated result and links to the detailed evidence bundle.
- A deliberately broken or mismatched identity/configuration test makes the aggregate gate fail. This proves the orchestrator detects a broken chain rather than merely reporting green by default.

Do not report the control plane as “built”, “integrated” or “working” until this acceptance test passes. If some integrations cannot be enabled because of plan, access or secret configuration, report the repository work completed and list the integration as BLOCKED, not complete.

### Credentials and permissions

- Use least-privilege GitHub permissions. Prefer workflow-scoped permissions and short-lived identity federation/OIDC where supported by the connected services.
- Use separate service credentials for preview/staging and production. The verification runner must not receive production write credentials.
- Store credentials only in approved GitHub/Vercel/Supabase secret stores or the agent's secure secret manager. Never place values in source code, markdown, command output, test artifacts or PR comments.
- Never assume a GitHub PAT has write permissions or that a connector can create branches, edit files or open PRs. Verify actual capabilities before claiming an action succeeded.
- Never use a Supabase service-role credential to prove ordinary-user RLS behaviour.
- Do not add broad GitHub, Vercel or Supabase permissions merely to make the automation convenient. Document the minimum missing permission and why it is needed.

## 5B. Mandatory real-browser walkthrough: see and use the app as a person would

**A browser walkthrough is mandatory for every UI task and every task whose changes can affect a user journey.** The agent must open the actual deployed Freeborn Preview in an interactive browser session and operate the rendered application as a real user. Source inspection, API calls, unit tests, DOM snapshots or static screenshots alone do not satisfy this requirement.

### Walkthrough requirements

1. Open the exact Vercel Preview URL tied to the current commit and intended test database environment.
2. Use an interactive browser controlled by Playwright or an equivalent available browser-control tool. Prefer a headed/visible browser when the environment supports it. If the environment only supports headless execution, still perform actual browser navigation and interaction, capture screenshots and a Playwright trace, and clearly disclose that the session was headless. Never claim the agent used a visible browser when it did not.
3. Start from the real user entry point. Navigate through the actual pages, menus, dialogs and steps in the order a member would use them. Sign in with synthetic test accounts where authentication is required.
4. Click the real visible controls and enter realistic synthetic input. Do not invoke internal handlers with `page.evaluate`, call APIs directly, or mutate application state to substitute for the user interaction. Browser evaluation may be used for diagnostics after the real interaction, not as a replacement for it.
5. Visually inspect the rendered result after each important action. Check that the correct screen, text, state, loading indicator, validation message, success/error feedback and navigation appear. Check that the UI does not merely display an optimistic success while the server operation failed.
6. Capture screenshots at the important before/action/after states and retain a Playwright trace with action snapshots, console/network events and timing. Attach these to the evidence bundle. Screenshots must show the actual rendered app, not mockups or generated substitutes.
7. Test at the relevant responsive viewports. For user-facing responsive work, include a mobile-sized viewport and a desktop viewport unless the product route is explicitly desktop-only. Inspect for overflow, clipped controls, broken layout, unreadable text and inaccessible interactions.
8. Exercise keyboard navigation and accessible names for changed controls where relevant. Verify focus, labels, validation announcements and keyboard operation where the control is expected to support them.
9. Continue through the flow far enough to verify the real outcome, including reload/reopen persistence for server-backed changes. Do not stop after the click animation or toast message.
10. Test the relevant failure path in addition to the happy path. Cause a safe, controlled rejection/timeout in the test environment where possible and confirm that the UI shows an honest failure state, preserves user input where appropriate and allows a safe retry.

### Visual evidence standard

For every changed screen or interaction, provide:

- The Preview URL and exact commit SHA tested.
- The user journey and test account role (synthetic account only).
- Screenshots showing the relevant UI state before and after the interaction.
- A Playwright trace or equivalent replayable interaction record.
- The expected visual/functional result and the observed result.
- Any discrepancy, including layout defects, stale content, misleading success feedback, missing loading states or inaccessible controls.

A green Playwright assertion does not automatically prove visual quality. The agent must inspect the screenshots/trace and state what it visually checked. Do not claim a screenshot was inspected if it was merely generated and never reviewed.

### Walkthrough coverage

At minimum, walk through every control changed by the task and the complete user journey containing it. Also run the existing critical-journey smoke suite to check for regressions in adjacent flows. If a task changes shared navigation, authentication, discovery, profile, matching, likes, chat or common layout components, expand the walkthrough to every directly affected journey. List any part of the product not covered; never describe a partial walkthrough as a full application audit.

## 6. Required verification workflow

### Gate 0: Establish the baseline

Before editing:

1. Record repository, branch, current commit SHA and working-tree status.
2. Read applicable project instructions and this protocol.
3. Identify the affected user journeys, UI elements, handlers, API routes, database tables/functions and security boundaries.
4. Inspect existing tests and current CI status.
5. Determine whether the task requires schema changes, migrations, new environment variables or external service changes.
6. Identify a safe staging or Supabase branch environment for data-writing tests.
7. Record pre-existing failures separately so they are not falsely attributed to the current change.

Do not change unrelated code to make the task appear complete.

### Gate 1: Source, type and schema integrity

For changed code:

- Trace imports and rendering paths to prove the changed component is actually used.
- Confirm the event handler is connected to the visible control.
- Check types, nullability, validation and error paths.
- Check server/client boundaries and ensure privileged operations stay server-side.
- Check API request and response contracts.
- Compare generated Supabase types with the intended schema when relevant.
- Inspect migrations for destructive operations, unexpected defaults, data coercion, missing constraints and rollback implications.

Never assume a component is active because a file exists. Prove that it is imported and rendered in the actual route or flow.

### Gate 2: Automated test and build checks

Run the existing relevant checks, including as applicable:

- Type check.
- Lint and formatting check.
- Unit tests.
- Component or integration tests.
- Database/pgTAP tests.
- Production build.

Record the exact commands and their exit status. For failures, include the relevant output and distinguish new failures from known baseline failures. Do not suppress, skip or rewrite failing tests just to obtain a green result.

### Gate 3: GitHub and Vercel Preview linkage

1. Commit task changes on the authorized feature branch. Never force-push or push directly to protected `main` unless the founder explicitly instructs otherwise and repository policy permits it.
2. Record the final commit SHA.
3. Locate the Vercel deployment triggered by that exact commit.
4. Confirm the Vercel project and environment are correct.
5. Wait for the deployment result within the current task. Do not claim success while it is queued, building, errored or tied to another commit.
6. Inspect build output and relevant runtime logs.
7. Use the Preview URL as the final browser test target. Localhost tests may supplement, but do not replace, Preview verification.

If the GitHub or Vercel integration is read-only or lacks a required permission, do not claim that a push, deployment or log inspection occurred. Report the blocker.

### Gate 4: Playwright browser and UI execution

For each affected user journey, use Playwright against the exact Preview URL and complete the real-browser walkthrough in Section 5B. The walkthrough must use real visible controls and actual user navigation. A test that only calls APIs, evaluates internal handlers or asserts DOM state without a real user interaction does not satisfy this gate.

Register listeners before navigation and interaction:

- Browser console errors.
- Uncaught page exceptions.
- Page crashes.
- Request failures and timeouts.
- HTTP responses with error status codes.
- Relevant failed WebSocket or realtime connections, where applicable.

Inspect the accessibility tree or DOM to target real controls. Prefer stable accessible names, roles and test IDs over brittle CSS selectors or guessed coordinates.

Execute the actual user journey, including realistic form input and validation. Verify:

- The intended control is present and enabled when appropriate.
- The handler executes.
- Loading and disabled states behave correctly.
- Validation errors are visible and accurate.
- Success states reflect a confirmed server response.
- Error states are handled without silently presenting success.
- Retry behaviour does not create duplicate mutations.
- Navigation and return flows preserve the correct state.
- Reloading or reopening the page restores server-backed state where persistence is expected.

Do not fail indiscriminately on every 4xx response. A deliberate `401`, `403`, `404` or validation response may be correct in a negative/security test. Define the expected status for each request in advance. An unexpected status, unexplained request failure or unhandled error is a failure and must be investigated.

The walkthrough must capture actual rendered screenshots and a replayable Playwright trace (or an equivalent browser-session recording supported by the environment). Inspect those artifacts. Record whether the browser was headed/visible or headless. A headless run with inspected screenshots and trace is acceptable only when a visible browser is unavailable, and the limitation must be disclosed.

### Gate 5: End-to-end wiring proof for every changed control

For every changed button, toggle, form, menu action or interactive control, perform the real browser interaction described in Section 5B and build and verify this trace:

`Visible control → event handler → client state/action → network request or server action → API validation → authentication/authorization → database operation → returned result → rendered state`

Record the exact relevant component, handler, endpoint or server action, and affected database table/function. Do not assume every control must write to Postgres: explain the actual intended effect. For a client-only interaction, prove the expected local state transition. For a persisted preference or user action, prove the server-side mutation and persistence.

For server-backed operations:

1. Capture the request method, endpoint, safe payload fields and response status.
2. Confirm the response belongs to the action just performed.
3. Confirm the correct authenticated user context was used without disclosing tokens.
4. Inspect the exact database row or function result in the isolated test environment.
5. Confirm the expected user UUID ownership, values and relevant timestamps.
6. Reload the page or revisit the flow and confirm the state comes back from the server.
7. Test failure handling, including rejected requests and duplicate submissions.

A visual toggle change, optimistic client update, toast message or HTTP 200 alone is not sufficient proof of a persisted mutation.

### Gate 6: Supabase, Postgres and RLS truth

For tasks that touch Supabase or persisted user data:

- Verify the target project and database environment before running SQL.
- Prefer a dedicated Supabase staging project or isolated branch database.
- Run relevant schema and pgTAP tests where available.
- Inspect relevant RLS policies, grants, security-definer functions, pinned `search_path`, ownership checks and `auth.uid()` validation.
- Test at least the intended authorized user and relevant unauthorized or unauthenticated cases.
- Confirm users cannot read or mutate another user's private records.
- Verify storage policies separately when files or media are involved.
- Check trigger, RPC and Edge Function effects when they participate in the user flow.
- Confirm exact database effects using read-only queries after the test action.
- Clean up synthetic test records using narrowly scoped identifiers and only in the isolated test environment.

Do not use a service-role key to prove that ordinary-user RLS works. Service-role access bypasses normal user restrictions and cannot substitute for user-context tests.

Never run destructive tests, broad deletes, schema resets or production data mutations against Freeborn production. Production inspection must be read-only unless the founder explicitly approves a specific operation, target and scope. A general request to fix a bug is not permission to mutate production data.

### Gate 7: Security and failure-path testing

For each affected feature, consider and test the applicable cases:

- Unauthenticated request.
- Authenticated user without permission.
- Another user's record or identifier.
- Missing, malformed, oversized or unexpected input.
- Repeated requests and duplicate submissions.
- Expired or invalid session.
- Rate limiting and abuse controls.
- Database constraint or RLS rejection.
- Network timeout, offline state or server error.
- Stale client state and concurrent updates.
- Sensitive information accidentally exposed in responses, logs, URLs or browser storage.

Confirm server-side validation and authorization. Never rely on disabled buttons or hidden UI as the security boundary.

Inspect relevant security headers, CORS, CSP, cookie settings and redirect behaviour when the task affects them. Avoid changing security policy broadly without checking legitimate application dependencies.

### Gate 8: Vercel runtime and final environment check

After browser tests:

- Inspect relevant Vercel function or runtime logs for the test window, when available.
- Correlate errors with the tested route, request and deployment.
- Check for server exceptions, failed invocations, timeouts and unexpected redirects.
- Distinguish unrelated background noise from errors attributable to the task, with evidence.
- Confirm no required environment variable is missing. Report presence/absence only, never values.

A zero-error browser console does not prove that server-side functions had no errors. A clean Vercel build does not prove that runtime requests succeeded.

## 7. Error catcher requirements

For Playwright test runs, build a reusable error-capture layer where the repository's existing test architecture allows it. It should capture at minimum:

- `console.error` events.
- Uncaught page errors.
- Failed network requests.
- Unexpected HTTP error responses.
- Page crashes and navigation failures.
- Relevant failed WebSocket or realtime connections.
- Unexpected API response shapes or missing required fields.

The catcher must support an explicit allowlist for expected negative-test responses. It must not blanket-ignore all 4xx or 5xx errors, and it must not classify an expected `401` security test as a defect merely because the status is 401.

Attach route, test name, timestamp, verification run ID, deployment SHA and redacted request context to failure evidence where feasible. Ensure the failure is linked to the unified GitHub–Vercel–Supabase run manifest. Redact authorization headers, cookies, tokens, passwords, personal messages, private profile fields and other sensitive data.

Do not swallow exceptions or downgrade errors to warnings to make the suite pass. If an error is intentionally expected, assert it explicitly in the test and explain why.

## 8. Wiring inventory and change-impact map

For every feature task, maintain a focused wiring inventory for changed user-facing controls. Use a table like this in the task notes or test report:

| Control / user action | Component and handler | API / server action | Auth and validation | Database or intended state | Verification evidence |
|---|---|---|---|---|---|
| Example: Save preference | Actual component and handler | Actual endpoint/action | User ownership and input checks | Exact profile preference field | Playwright request, DB row, reload |

Fill it with real names and paths from the repository. Do not leave examples in place and do not guess endpoint or table names.

For broad features, break the work into a list of discrete controls and flows. A single passing happy-path test does not verify every control in the feature.

## 9. Network and HAR handling

Use Playwright's request and response events as the default network audit. Save a HAR only when it adds useful evidence or is needed to reproduce a defect.

Before storing or sharing HAR or proxy traces:

- Remove authorization headers, cookies, session tokens, API keys and credentials.
- Remove or mask personal information, private messages, profile data and sensitive preference answers.
- Avoid retaining request bodies that are not needed to reproduce the issue.
- Store evidence only in an approved, access-controlled location.
- Never commit raw HAR files or proxy captures to the repository.

Use `mitmproxy` only for an explicit unresolved network inspection need. It is optional, not a mandatory dependency for every task. Do not weaken TLS, browser security or application certificate validation in production to make proxy inspection possible.

## 10. Test data and cleanup rules

- Use synthetic accounts and synthetic data in staging or isolated branch environments.
- Record the identifiers of test records created by the current run.
- Keep test data clearly distinguishable from real users.
- Clean up only records created by that test, using exact identifiers.
- Verify cleanup after execution.
- Never delete or modify real production user data to tidy up a test.
- If cleanup fails, report the remaining test data and exact identifiers through a safe, non-sensitive channel.
- Do not expose real user profiles, chats, photos, verification records or sensitive preferences in evidence.

## 11. Migration and schema-change safety

Any migration that changes existing data must include a read-only preflight inventory of every affected value, including `NULL`, empty strings and unmapped values.

- Stop if the preflight discovers unexpected values.
- Do not silently coerce, discard or overwrite existing data.
- Confirm the migration's assumptions against the live staging schema and repository history.
- Prefer additive, backwards-compatible changes when possible.
- Check constraints, indexes, foreign keys, RLS and rollback implications.
- Ensure application code tolerates the deployment order that will actually be used.
- Do not assume a migration has run because its file exists.
- Verify the resulting schema in staging after applying migrations.

Apply migrations to production only with explicit founder approval for the exact migration and target environment.

## 12. Completion criteria

A task can be reported **VERIFIED COMPLETE** only when:

- The changed implementation is present in the final commit.
- Relevant static checks and tests have run and their results are recorded.
- The production build succeeds, when applicable.
- The exact commit has a `READY` Vercel Preview deployment, when deployment is part of the task.
- GitHub, Vercel, Supabase and Playwright identities are linked in the unified run manifest, or the unavailable integration is explicitly marked BLOCKED.
- Relevant Playwright user flows pass against that Preview.
- The mandatory real-browser walkthrough is completed for every changed control and affected journey, with inspected screenshots and a replayable trace or a clearly disclosed tooling limitation.
- Changed controls have been traced through their actual handlers and downstream effects.
- Expected network behaviour has been observed and asserted.
- Database mutations and persistence have been verified in staging when applicable.
- Relevant RLS and authorization cases have been tested when applicable.
- Relevant runtime logs have been inspected when access is available.
- Test data has been cleaned up or outstanding cleanup is reported.
- The full post-task reread of this protocol has been completed.
- The unified verification result and evidence bundle are attached to or discoverable from the related GitHub PR/run, when the required integrations are available.

If a task does not require deployment or database mutation, mark those gates **NOT APPLICABLE** and explain why. Do not manufacture unnecessary infrastructure work. For a smaller change, run the proportionate checks, but never skip a gate that the change actually affects. Any required gate marked **FAIL**, **BLOCKED** or **NOT RUN**, or any required identity link that cannot be proved, prohibits a **VERIFIED COMPLETE** status. Use **PARTIALLY VERIFIED**, **FAILED** or **BLOCKED** as appropriate.

## 13. Stop conditions

Stop and report the blocker rather than guessing when:

- A required source document or project instruction is unavailable.
- The canonical repository, branch or Vercel project cannot be established.
- The tested Preview cannot be tied to the intended commit.
- Required permissions or integrations are missing.
- A database write would target production without explicit approval.
- A migration preflight finds unexpected existing data.
- Documentation conflicts with an approved founder decision.
- A test result cannot be reproduced or its environment is unclear.
- A failure cannot be safely diagnosed within the authorized scope.

Do not claim success because a tool call was attempted. Report exactly what was and was not verified.

## 14. Mandatory evidence report

At the end of every task, provide this report. Include only real evidence from the current task.

### FREEBORN VERIFICATION REPORT

**Task:**  
**Repository / branch:**  
**Final commit SHA:**  
**Working tree:** Clean / changes remaining, with explanation.

| Gate | Status | Evidence |
|---|---|---|
| Baseline and instructions reviewed | PASS / FAIL / BLOCKED | Current branch, SHA and files read |
| Static and type checks | PASS / FAIL / BLOCKED / N/A | Exact commands and exit results |
| Unit/component/integration tests | PASS / FAIL / BLOCKED / N/A | Exact test commands and results |
| Production build | PASS / FAIL / BLOCKED / N/A | Exact command and result |
| Unified run identity | PASS / FAIL / BLOCKED / N/A | Run ID, repository/PR/commit SHA and manifest |
| Vercel Preview linkage | PASS / FAIL / BLOCKED / N/A | Preview URL, deployment ID/status and matching commit SHA |
| Supabase environment linkage | PASS / FAIL / BLOCKED / N/A | Non-secret project/branch identity and proof Preview uses it |
| Aggregated GitHub check | PASS / FAIL / BLOCKED / N/A | PR check/workflow URL and combined gate result |
| Playwright browser flows | PASS / FAIL / BLOCKED / N/A | Flows executed against exact Preview and results |
| Real-browser walkthrough | PASS / FAIL / BLOCKED / N/A | Headed/headless mode, actual controls clicked, screenshots inspected and trace link |
| Visual/responsive inspection | PASS / FAIL / BLOCKED / N/A | Viewports inspected and observed defects |
| Console and network catcher | PASS / FAIL / BLOCKED / N/A | Console errors, page errors, failed requests and expected-status exceptions |
| Control wiring | PASS / FAIL / BLOCKED / N/A | Control-to-handler-to-API-to-state trace |
| Supabase schema / pgTAP | PASS / FAIL / BLOCKED / N/A | Commands, project environment and results |
| RLS and authorization | PASS / FAIL / BLOCKED / N/A | User roles tested and outcomes |
| Database mutation and persistence | PASS / FAIL / BLOCKED / N/A | Redacted query and exact expected result, or reason N/A |
| Vercel runtime logs | PASS / FAIL / BLOCKED / N/A | Relevant log inspection result or access limitation |
| Test-data cleanup | PASS / FAIL / BLOCKED / N/A | Cleanup verification |
| Post-task protocol reread | PASS / FAIL | Confirm the entire file was reread before final verification |
| Unified evidence bundle | PASS / FAIL / BLOCKED / N/A | Manifest, logs, screenshots, trace and safe DB proof locations |

**Defects found:** List with severity, evidence and affected paths.  
**Known or pre-existing failures:** Keep separate from defects introduced by this task.  
**Unverified areas and blockers:** Be explicit.  
**Security implications:** State what was tested and what remains untested.  
**Final status:** VERIFIED COMPLETE / PARTIALLY VERIFIED / FAILED / BLOCKED.

Do not use phrases such as "everything works", "zero bugs", "fully secure" or "100% verified" unless the statement is narrowly defined and supported by concrete evidence. Prefer precise claims about the exact flows and environments tested.

## 15. Final operating instruction

This protocol must be used repeatedly, not merely read once at project takeover.

**Before every task: reread this entire file. After implementation: reread this entire file again, then execute the applicable verification gates and produce the evidence report.**

The workflow applies to every future prompt in this Freeborn web-app project unless the founder explicitly changes it. If a later prompt asks for work that conflicts with this protocol, explain the conflict and request clarification before taking the conflicting action.

## 16. Build and maintain the unified verification control plane

The agent must not leave GitHub, Vercel and Supabase as unrelated manual checks when the repository can safely coordinate them. The unified control plane in Section 5A is a required Freeborn engineering capability.

### Implementation sequence

1. **Inventory first.** Inspect current repository scripts, CI workflows, Vercel Git integration, Supabase GitHub/branching configuration, migrations, generated types, test framework and available connector/CLI permissions. Produce a short evidence-backed map of what already works and what is missing.
2. **Define the contract.** Specify the run manifest fields, environment identity checks, gate dependencies, secret boundaries, artifact layout, failure semantics and PR status behaviour before coding. Reuse existing conventions.
3. **Build one coordinator.** Implement a single documented entry point that orchestrates the existing tools and writes a machine-readable manifest plus a human-readable report. Use small adapters for GitHub, Vercel, Supabase and Playwright so one unavailable provider does not produce fabricated results.
4. **Wire the PR lifecycle.** Run the coordinator from the repository's CI/PR workflow where possible. Every run must be tied to the exact commit. Avoid duplicate deployments or conflicting CI jobs.
5. **Connect Preview environments safely.** Ensure the Vercel Preview uses the matching Supabase preview/staging environment. Verify project identity without printing secret values. If auto-provisioning is not available, document the required manual setup and fail closed until verified.
6. **Run an end-to-end proof.** Use a test PR and synthetic accounts/data. Prove the entire chain, including one real UI mutation, database verification, RLS negative case, cleanup and a deliberate misconfiguration test that correctly fails the aggregate gate.
7. **Document operations.** Add setup, required secret *names* (never values), least-privilege permissions, local run instructions, CI run instructions, artifact locations, troubleshooting and teardown/cleanup instructions. Add a pointer from the repository's root agent instructions to this protocol if the founder-approved scope permits it.
8. **Deliver separately.** Open a focused pull request for the control plane. Report what is genuinely operational, what remains blocked and any owner action required. Do not bundle unrelated product changes.

### Suggested repository shape

Inspect the existing structure first. If compatible, a maintainable implementation may use a layout similar to:

```text
scripts/verification/
  run.ts                 # single coordinator entry point
  manifest.ts            # run identity and evidence manifest
  github.ts              # commit/PR/check adapter
  vercel.ts              # exact Preview deployment adapter
  supabase.ts            # safe project/branch/schema adapter
  playwright.ts          # browser suite and trace adapter
  redaction.ts           # secret and PII-safe evidence handling
  gates.ts               # aggregate PASS/FAIL/BLOCKED logic
playwright/
  tests/                 # real user flows and regression smoke tests
  fixtures/              # synthetic accounts and test helpers
.github/workflows/
  freeborn-verification.yml
```

This is a suggested shape, not a mandate to duplicate existing folders or frameworks. Keep the implementation aligned with the repository's actual language, package manager and CI architecture.

### Minimum manifest fields

The manifest should record, where available:

- `verification_run_id`
- repository name and immutable repository identifier, if available
- PR number/URL, branch and exact commit SHA
- CI workflow/run ID and timestamp
- Vercel project identity, deployment ID, deployment URL, deployment state and associated commit SHA
- Supabase environment type (`local`, `staging` or `preview`), non-secret project/branch reference and migration head/status
- Playwright version, browser, viewport, test run ID and report/trace/screenshot artifact references
- each gate's status, command or operation, exit/result, timestamp and evidence reference
- redaction status and test-data cleanup status

Do not include tokens, connection strings, passwords, cookies, JWTs, private keys, OAuth secrets or raw personal data in the manifest.

## 17. Limits, completeness and honest claims

This protocol demands aggressive defect detection. It does not permit claims that every possible bug has been caught or that the app is impossible to break. Tests cover defined inputs, environments, roles, journeys and conditions. Untested paths, browser/device differences, provider outages, race conditions and unknown defects can still exist.

The agent must maximize detection by:

- Testing every changed control and all directly affected journeys.
- Running the relevant critical-journey regression suite on every PR.
- Adding a regression test for every confirmed defect before or with its fix whenever practical.
- Testing success, validation, authorization denial, server failure, timeout, retry, duplicate submission and persistence cases where relevant.
- Using synthetic multi-user accounts to test isolation and RLS.
- Checking responsive layouts and accessibility for affected interfaces.
- Keeping a known-failure and coverage-gap record rather than hiding skipped tests.
- Failing closed when evidence is missing or identities do not match.

A task can be **VERIFIED COMPLETE** only for the explicitly tested scope. State the exact coverage and remaining risk. Never write “no matter what, no bug can slip through”, “zero bugs guaranteed”, “fully secure” or “100% bug-free”. The enforceable promise is that the agent will not conceal a detected failure, invent proof, or report an untested claim as verified.

## 18. Reference documentation

Use official documentation and re-check it when implementing or upgrading integrations. Tool commands, feature availability, plan limits and configuration details can change.

- Playwright Trace Viewer: https://playwright.dev/docs/trace-viewer
- Playwright UI Mode: https://playwright.dev/docs/test-ui-mode
- Vercel Git deployments: https://vercel.com/docs/git
- Vercel deployment inspection: https://vercel.com/docs/cli/inspect
- Supabase Branching: https://supabase.com/docs/guides/deployment/branching
- Supabase deployment and branching: https://supabase.com/docs/guides/deployment
- GitHub Actions deployment environments: https://docs.github.com/en/actions/concepts/workflows-and-actions/deployment-environments

**Plan-sensitive note:** Supabase's official deployment documentation currently describes GitHub integration and CLI deployments as broadly available, while preview Branching availability has plan/configuration requirements. Confirm the actual Freeborn account capability before designing around preview branches. Do not assume a paid feature is available.

## 19. Ephemeral local/CI Postgres verification pipeline (owner-directed addendum, 2026-12-04)

The owner directed adding an ephemeral local/CI Postgres verification pipeline so database verification does not depend on paid Supabase branching. This section is additive; the isolation order in "Environment topology and safety" still applies, with the following approved standing mechanism inserted alongside options 1–3 when plan limits block a Supabase preview branch or a dedicated staging project:

**Approved mechanism — ephemeral replay on empty PostgreSQL 17.**

- `npm run check:migrations` — static validation: clean-start manifest schema, pinned replay-step count, per-input SHA-256 hashes, scheduling-migration exclusions, and migration-directory accounting. Fails on any silent drift.
- `npm run db:local-replay` — recreates an empty local/CI PostgreSQL 17 database, applies `scripts/db/supabase-local-shim.sql` (platform objects only: roles, `auth`/`storage`/`realtime` schemas, `extensions`, `supabase_realtime` publication — no application schema), then replays every hash-verified step of `supabase/clean-start/manifest.json` from scratch, and enforces the same post-replay catalog/security contract as the Supabase-project runner (public table/column/index/check counts, RLS enabled+forced on every public table, zero anonymous table grants, authenticated privileges policy-backed, empty auth/storage). The database is dropped on success (`--keep` to retain for debugging) and the runner refuses any non-local host.
- The same run executes `scripts/db/rls-assert.mjs`: RLS and GRANT assertions in `anon`, `authenticated` (simulated JWT via `request.jwt.claims`), `service_role`, and `freeborn_runtime` contexts — including the We-Met `date_outcomes` server-only privacy contract (browser roles refused at the GRANT layer; reporter-owned unique rows; `met`-only and reported/updated window CHECKs; runtime/service read paths), participant vs outsider visibility on match/message reads, spoofed-sender refusal, zero-anon-leak scan, and the policy-backing scan for every authenticated table privilege. Supabase changed default GRANT/REVOKE behaviour on 2026-10-30; the grant assertions pin that contract so drift fails the run.
- `.github/workflows/db-verification.yml` runs `check:migrations` + `db:local-replay` on every pull request against a `postgres:17` service container, before any Preview walkthrough that mutates data.
- What this does **not** prove: hosted Supabase platform behaviour (GoTrue auth flows, PostgREST, Realtime service, Storage API, Vault/pg_cron/pg_net — the two scheduling migrations remain excluded by manifest policy), or production migration provenance. When a cloud mutation target is required, the isolation order above still governs (preview branch, dedicated staging project, or owner-approved exception). Report such needs as BLOCKED with the owner action required — never silently write to production.
