# Newborn Swing Brief: Sandbox the Live Preview

Dec 9, 2026

The IDE's live preview runs student JavaScript at the app's own origin. When a teacher opens a student's project, including the teacher's read-only view, that student's code runs with the teacher's session. A student could write a script that calls teacher-only routes as the teacher: approve their own listing, edit cards, or change other students' work.

Fix this so that every place the app runs student-written HTML or JavaScript does it in an isolated origin, the same way milestone 1 isolated published sites. Everything students can do in the preview today must keep working.

This brief needs **no database changes**. If you find you need one, stop and explain why before going further.

## 1. Read first, then report before writing code

**Find every place student-written HTML or JavaScript is rendered**, including at least:

- the live preview in the student's project IDE;
- the teacher's read-only view of a student's project;
- the "Try it" card projects and any card starter that opens in an editor with a preview;
- anywhere else you find (search for `iframe`, `srcdoc`, `contentWindow`, `contentDocument`, `document.write`, blob URLs).

**For each one, report:**

1. How it's rendered: a `srcdoc` iframe, a blob URL, or a page served from an app route.
2. Its current `sandbox` attribute, if any.
3. How the project's CSS, JS and other files get into it: inlined into the document, or loaded from an app route. If they're loaded from a route that requires sign-in, say so, because an isolated origin won't send the session cookie.
4. How `preview-nav.js` and the console strip talk to it: `postMessage`, or direct access to `contentWindow` / `contentDocument`.
5. Whether the menu data address sends `Access-Control-Allow-Origin: *`.
6. Whether any card, starter or student project you can see uses `localStorage`, `sessionStorage`, `document.cookie` or `alert`.

Also report anything in this brief that conflicts with the code. **Wait for my go-ahead before writing code.**

## 2. What to build

### Isolate every student preview

- Every iframe that renders student code gets:
  - `sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"`
  - **Not** `allow-same-origin`. That would undo the isolation.
  - **Not** `allow-top-navigation`. A student page must not be able to navigate the IDE away.
- If a preview is currently served from an app route rather than `srcdoc`, either switch it to `srcdoc` or send the route with the sandbox Content-Security-Policy header from milestone 1. Say which you chose and why.
- Put the iframe creation in **one shared helper**, so every preview uses the same attributes and any future preview gets them automatically.

### Communication between the IDE and the preview

- The IDE must never reach into the preview's `contentWindow` internals or `contentDocument`. All communication goes through `postMessage`.
- Every message handler in the IDE checks `event.source === <that preview iframe>.contentWindow`. Don't check `event.origin`: it will be `"null"`.
- Treat every message from the preview as untrusted student data:
  - Console output is shown with `textContent`, never as HTML.
  - A navigation request from `preview-nav.js` is honored only if it names a file in the project. Anything else is ignored. External links open in a new tab through the browser, not through the IDE.
  - Ignore any message type the IDE doesn't expect.

### Keep everything working

- **Console strip:** `console.log`, `console.error` and uncaught errors still show, posted from a small script injected into the preview.
- **`preview-nav.js`:** clicking a link to another page in the project still shows that page in the preview.
- **Project files:** the preview still uses the project's current CSS and JS files. If they currently load from a signed-in route, inline them into the preview document instead.
- **Fetching:** the menu data address, `/listings/<slug>.json` and `/listings/practice.json` all work from the preview. If the menu data address doesn't send `Access-Control-Allow-Origin: *`, add that header to that route only. That's the one change allowed to the menu data feature.
- **Live update:** typing in the editor still refreshes the preview as it does now.
- **`alert`** keeps working (that's why `allow-modals` is included).
- **Known side effect:** `localStorage`, `sessionStorage` and cookies are unavailable in the preview. If step 1 found any card that relies on them, report it rather than working around it.

## 3. Do not touch, and out of scope

**Do not change:**

- The database, any migration, or any table.
- Site publishing and the `/site/` routes (already isolated).
- Listings, the listing form, the approval queue and the data addresses, except to confirm they work from the preview.
- The checkpoint card system, card editor, ladder editor and card seed data, except where a card renders student code in a preview.
- Student progress tracking and the teacher progress grid.
- The menu data grid, apart from the one header above.
- How project files are saved.
- The Python problems and the Python runner.
- Google sign-in, sessions and cookie settings.

**Out of scope:** team projects, the Restaurant Row page, and any new features.

## 4. Testing rules

- Test scripts may only create and delete records they created themselves. They must never modify or delete existing records, locally or anywhere else.
- Test in Chrome (students use Chromebooks) and also in Firefox.

## 5. Acceptance checks and report

**Security** (use a test student project whose script tries each of these)

- [ ] Opened in the teacher's read-only view while signed in as a teacher, a script that calls a teacher-only route with `fetch(..., { credentials: 'include' })` gets no useful response.
- [ ] The same is true in the student's own IDE for a student-only route belonging to the student.
- [ ] `document.cookie` is empty and `localStorage` is unavailable inside the preview.
- [ ] `window.parent.document` and `window.top.document` throw an error; `window.top.location = '...'` does not navigate the IDE.
- [ ] A script that posts fake messages to the parent (a console message containing HTML, a navigation request to an outside address, an unknown message type) causes nothing beyond plain text in the console strip.
- [ ] Every preview in the list from step 1 uses the shared helper and the sandbox attributes above.

**Nothing else broke**

- [ ] A multi-page project: links between pages work in the preview, and each page's CSS and JS load.
- [ ] The console strip shows `console.log` output and uncaught errors.
- [ ] Cloudinary images show.
- [ ] A page that fetches its menu data address gets its data in the preview.
- [ ] The R10 card's code (`fetch('/listings/practice.json').then(getJson).then(showListings)`) shows the practice restaurants in the preview.
- [ ] `alert('hi')` works.
- [ ] Typing in the editor still updates the preview.
- [ ] The interactive cards' starters (I1 to I6) and the "Try it" card projects work as before.
- [ ] Publishing, listings, cards, the ladder editor, the progress grid and the Python problems work as before.

**Report back with:**

1. A list of every file changed or added, with one line on what changed.
2. Your step 1 findings for each preview.
3. The results of each check above, and anything you couldn't check.
4. Anything you were unsure about, or did differently from this brief, and why.
