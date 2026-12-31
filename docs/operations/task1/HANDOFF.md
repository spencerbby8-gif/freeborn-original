# Task 1 — core product completion: live handoff

Branch: `fix/core-journeys-task1` (contains PR #145 work plus later fixes). Do not merge. Do not touch Production.

## Test target
- Supabase Preview `tqiyuqbyypidwvaawrgj` ("clean replay"), the only non-production database with the current schema.
  `paskturljojjopxhnrik` (the default Vercel Preview database) is stale: no Stories, quota, We-Met or suspension tables.
- Vercel project `prj_3Y6fEI3YedWsffXGHXWPwesu7BOL`; branch-scoped Preview variables are needed to point this branch at `tqiyuqbyypidwvaawrgj`.
- Controlled accounts: the two existing onboarded `a3-…@example.test` members ("Ada Test", "Ben Test"). Create no new ones.

## Status
- [x] `cb2e2ae` runtime-role grants (earlier session; present on Preview)
- [ ] CI on this branch (never run before the draft PR was opened)
- [ ] Six-journey hosted browser walkthrough
