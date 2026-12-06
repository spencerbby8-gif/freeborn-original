# Testing GPS acquisition & location recovery on an Android phone (Brave)

Scope: manual test instructions for the B3 location repair (onboarding **Location
Step** and the **Discovery** location control) in the Brave browser on Android.
These are browser tests — they do not claim native-app, iOS or device-farm
acceptance. Pair them with the automated matrix in
`scripts/prototype/location-recovery.cjs`.

## Before you start

1. Android **Settings → Location → On**, mode **High accuracy** (GPS + Wi‑Fi +
   mobile networks). Without this, expect the *GPS unavailable* paths below.
2. Open the staging preview URL in **Brave for Android** and sign in with a
   **synthetic** account (never production).
3. Brave permissions: **Settings → Site settings → Location → Ask (default)**.
   Per-site: tap the padlock/permissions icon in Brave's address bar →
   *Permissions* → *Location* → **Allow** (or **Block** to test denial).
4. The onboarding flow must run in a **regular tab**, not the embedded preview
   panel — Brave blocks precise location inside previews. If the app shows
   *"The preview panel blocks precise location…"*, use **Open in new tab**
   at the top of the page first.
5. Optional debugging: on the phone open `chrome://inspect` (Brave is
   Chromium-based) and connect from desktop DevTools over USB, or just capture
   screenshots — every state below is visible without DevTools.

## Scenario matrix — expected behaviour

| # | Do this | Onboarding — Location Step | Discovery (deck heading control) |
|---|---------|----------------------------|----------------------------------|
| 1 | **Allow** location on first tap of *Use my location* / *Find people in my area* | Button shows *Finding you…* (≤15 s per attempt), then *Finding your city…*, then **Location captured** + `Detected: <City>, <Region> · <CC>`; city field auto-filled | Control shows *Finding your area…* (busy, disabled) briefly, then the heading becomes **`<Morning\|Afternoon\|Evening\|Tonight> in <City>`** (device local time) and the label becomes *Refresh my location* |
| 2 | **Deny** the permission prompt (or Block in Brave site settings) | Immediate message: *"Precise location was denied in your browser settings. Allow location access for this site and try again, or type your city below."* — **no retries**, manual option auto-selected, GPS button re-enabled | *"Location access is off. Turn it on in your browser settings, or continue with your saved city."* + **Continue with my saved city** button; control returns to *Find people in my area* (never stuck) |
| 3 | Turn **OS Location off** (or stay deep indoors with no signal), then tap | Four bounded attempts, then *"Your device couldn't get a position (GPS unavailable). Turn GPS on, step outdoors, then try again — or type your city below."* | *"Your device couldn't find a position (GPS unavailable). Try again outdoors, or continue with your saved city."* + saved-city button |
| 4 | **Slow GPS** (cold start, outdoors): allow up to ~15 s per attempt | UI stays on *Finding you…* while trying but must resolve within ~75 s total (4 × 15 s + gaps); never indefinitely | Busy state must clear within ~18 s even if the browser never answers (watchdog), then the timeout message + saved-city button |
| 5 | **Reverse geocoding fails** (e.g. block `api.bigdatacloud.net` in Brave) while GPS works | *"We captured your position but couldn't look up the city name — type your city below."* — coordinates stay real GPS; type the city and Continue | Heading stays generic **Date like you mean it** (no invented city); the GPS save still happens; nearby search works from coordinates |
| 6 | GPS returns a position the **server rejects** (network mismatch / teleport guard) | n/a (onboarding saves the draft directly) | Server message shown + **Continue with my saved city** → after clicking: **Using your saved city — `<City>`.** |
| 7 | Save again **within 5 minutes** (rate limit) | n/a | *"Location already updated recently. Try again in a few minutes."* — **no** saved-city button (the coarse save is rate-limited too) |
| 8 | Saved-city button with **no city on the profile** | n/a | *"No saved city yet. Add your city to your profile, then try again."* and the button disappears |
| 9 | **Type it myself** — manual entry | Works at any time, even while *Finding you…* is shown (it cancels the GPS attempt). Save sends `location_source: manual` with **latitude/longitude/accuracy = null** — verified in the database, no coordinates written | n/a (Discovery manual path = saved-city button, which sends `{useSavedCity:true}` only) |

## Database / privacy spot-checks (staging, synthetic account)

- After scenario 9: `user_private_locations` row must have `source = 'manual'`,
  `latitude IS NULL`, `longitude IS NULL`.
- After scenario 1: `source = 'gps'` with coordinates present.
- **No raw coordinates** may appear in the browser console, server logs or any
  public profile field (the automated suite asserts the console part).

## Filing results

Record: scenario number, screenshot (each state is distinctive), account id,
approximate time. Do **not** paste exact coordinates into the report — city and
`source` are enough. Any state that stays stuck (e.g. *Finding you…* or
*Finding your area…* with no message afterwards) is a failure: capture the
screenshot and the `chrome://inspect` console.
