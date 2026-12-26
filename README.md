# ExamLock

Browser-based lockdown exams for a classroom. Teachers build an exam, open it
with a join code, and watch a live monitor. Students join by name and code, the
exam goes fullscreen, and leaving the tab or window is flagged.

React 19 and Vite on the front end. Express 5, Socket.IO and SQLite on the back
end. One Node process serves the API, the socket, and the built frontend.

## Run

```bash
npm install
npm run dev        # Vite dev server on 5173 proxying to the API on 3001
npm run build      # production bundle into dist/
JWT_SECRET=<long random string> npm start   # serve dist/ and the API from one process
```

Environment variables. Only `JWT_SECRET` is required, and only outside
`npm run dev`:

| Variable | Purpose |
|---|---|
| `PORT` | API and static port, default 3001 |
| `DB_PATH` | SQLite file, default `server/examlock.db` |
| `UPLOADS_PATH` | Folder for uploaded question files, default `uploads/` |
| `JWT_SECRET` | Token signing secret. `npm start` refuses to run without a private value, because the development default is public. Keep it the same across restarts; changing it logs every teacher out. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Create or promote a superadmin account on startup. An existing account keeps its password |
| `RESET_ADMIN_PASSWORD` | Set to `1` for one start to change the superadmin's password to `ADMIN_PASSWORD`, then remove it |

Node 20.19 or newer is required.

To generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Teacher accounts

The superadmin manages accounts on the admin page. Links are shown once, work
once, and are passed on by the admin; ExamLock sends no email.

- **Create invitation** makes a link to register with, valid for 7 days. Nobody
  can register without one. Only on a server with no superadmin is registration
  open to anyone.
- **Reset password** makes a link for that teacher to choose a new password,
  valid for 24 hours. Using it signs the account out everywhere else.

After 10 wrong passwords for an account within 15 minutes, signing in to it is
blocked until those 15 minutes are over. A browser that has signed in to the
account before is counted separately, so somebody guessing elsewhere cannot
lock a teacher out of their usual computer. Whoever is signed in stays signed
in. A password reset ends the wait for that account.

If the superadmin forgets the password, set `ADMIN_PASSWORD` to a new one and
`RESET_ADMIN_PASSWORD` to `1`, restart, sign in, and remove
`RESET_ADMIN_PASSWORD` again.

## Late work

The server keeps each student's clock from the moment they join, so rejoining
does not restart it. Work that arrives more than two minutes after a student's
time ran out, or after the exam was closed, is still saved, because it may only
have been waiting for a connection. It is marked late in the Submissions tab and
the CSV, and the teacher decides whether it counts.

## Grading

Each question has its own number of points, set in the exam builder (1 unless
changed). Multiple choice is graded automatically and an empty answer counts as
0. Written answers and drawings are graded in the Submissions tab: open a
student, enter the points, and press Enter to save and move on. The total and
the CSV's Total Points column appear once everything is graded.

If a question's points change later, answers already graded by hand are asked
for again. Students do not see points or scores.

## Student names

A name belongs to the first browser that joins a sitting with it. That browser
can close the tab and rejoin; anyone else using the same name is asked to add
an initial.

## Saved answers and broken devices

Answers are saved to the server every couple of seconds while a student works,
and on the student's device in between, so a lost connection loses nothing. The
Live tab shows who is disconnected and when their answers were last saved. For
a disconnected student the teacher can:

- **Allow new device**: the next device to join with that name continues with
  the saved answers and the remaining time. The old device stops counting.
- **Hand in saved answers**: submits what was saved, for a student who cannot
  come back. If the student submits after all, their own submission replaces it.

## Backups

Every night, around 10:00 UTC, the server saves a compressed copy of the
database in a `backups/` folder beside it and keeps the last 7. It keeps fewer
when they would take more than a quarter of the disk, and makes none when the
disk is nearly full, because students' answers need the space.

Those copies are on the same disk as the database. To be safe if the disk is
lost, sign in as the superadmin now and then, above all after exams, and use
**Download full backup**. The zip holds the database, all uploaded files and
the restore steps. It contains student names and answers, so keep it private.

To restore, outside exam time:

1. Take `examlock.db` from the zip, or download a nightly copy from the admin
   page.
2. Copy it into the folder of the current database under the name `restore.db`.
   With Railway's command line tool, when the database is at the top of the
   volume:

   ```bash
   railway volume files upload ./examlock.db /restore.db
   ```

3. If question images or PDFs are missing too, copy the zip's `uploads/` files
   into `UPLOADS_PATH`.
4. Restart the server. It checks `restore.db`, swaps it in, and logs "Restored
   the database from restore.db". A damaged file is refused and the current
   database stays in use.

The replaced database is kept beside it as `before-restore-<time>.db`. Delete it
once you no longer need it.

## Locked-down devices

ExamLock can see what happens in its own tab, not what floats above the
browser or sits on a second device. `docs/device-lockdown.md` lists the kiosk
and single-app options per platform, what each one buys, what to allow through
URL filters (the Desmos calculators load from `www.desmos.com`), and when a
native client would be worth building.

## Changelog

The page at `/changelog` lists improvements for teachers and students. It is
linked at the bottom left of the home page and the teacher dashboard. To add an
entry, put it at the top of `src/changelog.js`.

## Tests

```bash
npm test
```

GitHub runs the same command after every push (`.github/workflows/test.yml`).

Each test file starts its own server on a free port against a throwaway
database, so the suite never touches real data.

- `test/http.test.mjs` covers the API: student payload shape, session ownership,
  CSV export.
- `test/socket.test.mjs` covers Socket.IO access: who may join the live feed,
  what students receive, who may pause.
- `test/backup.test.mjs` covers backups: nightly copies, the space limit, the
  full download, and restoring from it.
- `test/accounts.test.mjs` covers invitations, password resets, and the limit on
  wrong passwords.
- `test/safety.e2e.test.mjs` checks in the browser that no work is silently
  lost: autosave and moving to a new device, duplicate names, drawings,
  violations and pauses across a reload, refused submissions, and the
  exam builder's answer key and failed saves.
- `test/grading.e2e.test.mjs` covers scoring, saving points, the CSV totals, and
  grading a class in the browser.
- `test/e2e.test.mjs` drives the built app in headless Chromium. The browser
  tests skip when Playwright is not available. To enable them either install
  Playwright as a dev dependency and its Chromium build:

  ```bash
  npm i -D playwright && npx playwright install chromium
  ```

  or point the suite at an existing install with `PLAYWRIGHT_PATH` and,
  if needed, `CHROMIUM_PATH`.
