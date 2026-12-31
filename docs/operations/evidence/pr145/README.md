# PR #145 Preview evidence

Deployment `freeborn-19fr27gea` = QA head `e3387ae` (#142 + #144 + #145 at
`64fc410`), database `tqiyuqbyypidwvaawrgj`. Production was not used.

| Run | Result | File |
|---|---|---|
| Suspension suite | 71/71 | `preview-suspension.json` |
| Member journey | 151/151 | `preview-journey.json` |
| Browser walkthrough | 14/14 | `preview-browser.json` |
| Signed-URL save-back, malformed and 3 MB bodies | 7/7 | `preview-signed-url-roundtrip.log` |
| Database: identity, RLS, grants, storage, Realtime policies, cleanup | see file | `preview-database.log` |

The browser suite checks that photos decode, not that they are visible; its
profile screenshot is taken during the 300 ms fade-in and looks blank. A separate
capture 12 s after load showed the photo correctly.

Cleanup: 0 orphaned storage objects, 218/218 cleanup jobs completed, temporary
policies and QA variables removed. Synthetic suspension history remains, because
it is append-only by design.
