# QA Report: Asmin Admin Task Manager

**Date:** 2026-12-19 · **Build:** branch `claude/admin-task-manager-prd`

## Result

| Suite | Result |
|---|---|
| Unit tests (`node:test`) | **12 / 12 passed** |
| End-to-end tests (Playwright), run 1 | **379 passed, 0 failed**, 84 skipped on purpose |
| End-to-end tests (Playwright), run 2 (stability check) | **379 passed, 0 failed**, 84 skipped on purpose |

Why tests are skipped on purpose: API-level security checks run once, on Desktop 1440, because they don't depend on screen size. Laptop-only checks (mouse drag-and-drop, keyboard shortcuts) are skipped on phones, and phone-only checks (tap-target size) are skipped on laptops.

### Devices tested

| Profile | Screen | Layout |
|---|---|---|
| Desktop 1440 | 1440×900 | Sidebar |
| Laptop 1280 | 1280×720 | Sidebar |
| Tablet iPad (gen 7) | 810×1080, touch | Bottom bar + **+** button |
| Android Pixel 7 | 412×839, touch | Bottom bar + **+** button |
| iPhone 14 | 390×664, touch | Bottom bar + **+** button |
| iPhone SE (small) | 320×568, touch | Bottom bar + **+** button |

> **Limitation:** only the Chromium browser is installed in the test environment, so phone and tablet profiles use Chromium with each device's screen size, touch and mobile settings. Real Safari (WebKit) and Firefox were **not** run. Install them with `npx playwright install webkit firefox` and add projects to `playwright.config.js` to cover them.

## Scenario coverage (positive ✅ and reverse/negative ⛔)

### Sign-in and sessions (`auth.spec.js`)
- ✅ Valid sign-in lands on Home. Session survives a reload. Email is case-insensitive and trimmed. Show-password toggle works.
- ⛔ Wrong password: generic error, password field cleared.
- ⛔ Unknown email: the *same* message (no account enumeration).
- ⛔ Empty fields are checked before anything is sent.
- ⛔ After 5 failed attempts the account locks, and even the correct password is refused. The audit log records it, and an admin password reset unlocks it.
- ⛔ A deactivated user can't sign in, and their open session ends immediately.
- ✅ Sign-out: reload and the back button don't get back in, and the API returns 401.
- ✅ Changing your password signs out your other devices.
- ⛔ First-run setup can't be repeated to create a second owner.

### Task lifecycle (`tasks.spec.js`)
- ✅ Quick add reads the date, priority, category and labels from plain text.
- ✅ Full editor with every field. Everything is still there after a reload.
- ⛔ Blank title rejected. Quick add with only tags and no title is refused.
- ⛔ Script injection in a title or description is shown as plain text and never runs.
- ⛔ The API rejects invalid input: title over 200 characters, unknown priority or status, invalid date (Feb 30), deactivated or unknown assignee, more than 10 labels, empty checklist item, description over 5000 characters, malformed request data.
- ✅ An edit appears in History with old → new values.
- ✅ One-tap complete, then Undo. Undo of a saved edit.
- ✅ Restore an earlier version from History.
- ✅ Checklist add, tick and progress. Comments, with an empty comment refused.
- ✅ A repeating task creates the next one **exactly once**, even if it's toggled done/not done again.
- ✅ Delete, then Undo. Restore from Trash keeps every field and the full history.
- ⛔ "Delete forever" stays disabled until the exact title is typed, and the audit log keeps a record.
- ⛔ A trashed task can't be edited. A live task can't be deleted permanently.
- ✅ Search, filters and sort, remembered after a reload. ⛔ No results shows a helpful message, and special characters like `%` and `_` are searched as normal text.
- ✅ Dashboard cards open the matching filtered list.

### No data loss / no history loss (`data-safety.spec.js`)
- ✅ The draft of a **new** task survives a page reload or crash and can be restored.
- ✅ The draft of an **edit** survives a reload, and is never applied without asking.
- ✅ Closing with unsaved changes offers Keep editing / Discard / Save, and changing page is guarded too.
- ✅ Discard really discards (no leftover draft).
- ⛔ **Two people edit the same task:** the conflict is detected, "Keep mine" saves only *my* fields, and the other person's change is kept.
- ✅ "Use theirs" loads the latest version.
- ⛔ **Server unreachable** while saving: an error is shown, the edits stay in the panel, and a retry succeeds.
- ✅ An offline banner appears when the connection drops.
- ⛔ **Session expires mid-edit:** after signing in again, the panel reopens with the draft.
- ✅ An unsent comment is kept when the panel closes.
- ✅ History records every action in order. Saving without changes adds nothing.

### Roles and web security (`rbac-security.spec.js`)
- ⛔ Members don't see the People or Audit pages, and opening them directly shows "Admins only".
- ⛔ A member opening someone else's task sees it read-only, with no Save or Delete.
- ✅ A member can edit a task assigned to them, but can't delete it.
- ⛔ A member calling admin APIs or editing or deleting others' tasks directly gets **403**. The attempt is audited and the data is untouched.
- ⛔ An admin can't demote or deactivate themselves.
- ⛔ Weak, common, letters-only or duplicate passwords and emails are rejected.
- ⛔ Cross-site request forgery: a change without the security token gets 403. Form-encoded requests get 415. Cross-origin requests get 403.
- ✅ Security headers (Content Security Policy, framing blocked, nosniff, no X-Powered-By), cookie flags (HttpOnly, SameSite=Strict), and API responses marked never to be cached.
- ⛔ CSV export neutralises spreadsheet formulas (`=HYPERLINK(...)`).
- ⛔ API calls without a session get 401. Unknown routes get 404.

### Admin tools (`admin.spec.js`)
- ✅ The onboarding template creates its 7-item checklist. The IT check template repeats monthly.
- ⛔ A template that needs a name won't continue without one.
- ✅ Add a person, change their role, deactivate and reactivate them.
- ⛔ Duplicate email and weak password errors appear on the right field. An admin can't change their own role.
- ✅ The audit log records events, and its filter works.

### Every device (`devices.spec.js`, run on all 6 profiles)
- ✅ No page scrolls sideways (all 9 pages).
- ✅ The right navigation for the device: sidebar, or bottom bar with **+** button and "More" menu.
- ✅ Adding a task the natural way on each device. The task panel fits the screen, with Save visible.
- ✅ Phone buttons are at least 40 px tall.
- ✅ Board: move a card with the menu (touch and keyboard) and by drag-and-drop (laptops).
- ✅ Calendar: tap a day to see its tasks. "Add on this day" fills in the date.
- ✅ The dark mode choice is remembered.
- ✅ Keyboard shortcuts work.
- ✅ Accessibility check (axe-core, WCAG 2 A/AA): **no serious or critical problems** on Home, Tasks, Board, Calendar, the task editor and Sign-in, in **light and dark** themes.

### Unit tests (`tests/unit/core.test.js`)
- Quick-add parser: relative and absolute dates, rolling into next year, invalid dates, priority, labels, @person, repeat, and making sure ordinary words aren't mistaken for dates.
- Repeating dates across month ends (Jan 31 → Feb 28/29) and leap years.
- CSV escaping, input clean-up, password policy and hashing.
- **The audit log and history can't be updated or deleted** (database rules).
- **Data survives a server restart** (the SQLite file is durable, and sessions survive too).

## Defects found by QA and fixed

| # | Severity | Defect | Fix |
|---|---|---|---|
| 1 | **High** | In the new-task form, the cursor jumped back to the title box after any redraw (for example after tapping "Assign to me"). The next Enter created the task early with half the fields missing. It was found as an intermittent test failure and traced with a log of every task write. | The title box is focused only when the panel first opens. |
| 2 | **High** | After the session expired mid-edit and the user signed in again, the task panel didn't reopen, so the draft wasn't offered. | Ending the session closes the panel but keeps the draft, so it's offered again after sign-in. |
| 3 | Medium | Signing in while an old session was still valid was refused (403, security token). | Signing in and first-run setup start a new session, so they no longer need the old session's token. They're still protected by the JSON-only and same-origin checks. |
| 4 | Medium | The Settings page scrolled sideways on 320 px phones. | The page now uses a layout that can shrink, and the profile row wraps. |
| 5 | Medium (accessibility) | Labels in pop-up forms weren't linked to their inputs, so screen readers couldn't name the fields. | A shared field helper now links each label to its input. |
| 6 | Medium (accessibility) | Low colour contrast: grey text on the calendar day headers, faded completed tasks on the calendar, and footnote text over the amber circle on the sign-in page. | Darker grey text, no fading, and the amber circle moved. |
| 7 | Low (accessibility) | Invalid screen-reader roles on the calendar. Avatars had a label but no role. | Fixed both. |
| 8 | Low | The top-bar search button had the same name as the search box. | Renamed it "Open search". |
| 9 | Low | Home didn't refresh after a quick add. | Home now refreshes when tasks change. |
| 10 | Low | The strict security policy blocked inline styles. | Styles are applied through script instead, so the policy stays strict. |

## Known limitations / next steps
- Real WebKit (Safari) and Firefox weren't tested (not installed here), so iPhone and iPad results come from emulation on Chromium.
- Not yet implemented, from the PRD: SSO/SCIM, two-factor login, email notifications, offline editing with a sync queue (drafts are already kept on the device), file attachments.
- The audit log has no retention or export screen yet. The JSON backup covers tasks only.
