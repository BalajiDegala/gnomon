# Gnomon end-to-end tests: runbook

Browser tests (Playwright) that sign in to Gnomon and click through the new features as real people
would, then cross-check what was saved in the database.

They run against a **separate test copy of Gnomon**:

|          | Live Gnomon (Docker)  | Test copy (this folder)           |
| -------- | --------------------- | --------------------------------- |
| Website  | http://localhost:8081 | http://127.0.0.1:5174             |
| API      | inside Docker         | http://127.0.0.1:4100             |
| Database | `gnomon`              | `gnomon_e2e` (wiped on every run) |
| People   | your real staff       | 9 made-up `e2e.*` test accounts   |

Your live site and data are never touched. Every script refuses to run if the database name does
not end in `_e2e`.

---

## 1. One-time setup (about 2 minutes)

```bash
cd /dd/ayon/git/gnomon
qa/e2e/scripts/setup.sh
```

This builds the shared package and downloads the Chromium browser Playwright uses (~115 MB, into
`~/.cache/ms-playwright`). If a later run says Chromium is missing system libraries, ask an admin
to run the command the script prints (`playwright install-deps`, needs sudo).

## 2. Start the test copy of Gnomon

```bash
qa/e2e/scripts/start-stack.sh
```

Wait for:

```
api is up: http://127.0.0.1:4100/api/v1/health/ready
web is up: http://127.0.0.1:5174/
```

It runs in the background, from the current source code (no Docker rebuild needed). Logs:
`qa/e2e/.run/api.log` and `qa/e2e/.run/web.log`. MongoDB must be running (it is the same MongoDB
server, a different database).

## 3. Run the tests

```bash
qa/e2e/scripts/run-tests.sh
```

This **re-seeds the test database first**, then runs every test on a desktop screen, plus the
Administration layout tests on a phone-sized screen. It takes about 2–3 minutes. Expected ending:

```
  12 passed (2.4m)
```

Useful variations:

```bash
qa/e2e/scripts/run-tests.sh tests/02-timecard-continuation.spec.ts   # one file
qa/e2e/scripts/run-tests.sh --project=desktop                         # desktop only
qa/e2e/scripts/run-tests.sh -g "Change exit time"                     # tests whose name matches
qa/e2e/scripts/run-tests.sh --headed                                  # watch the browser (needs a display)
qa/e2e/scripts/run-tests.sh --ui                                      # Playwright's interactive UI (needs a display)
```

## 4. Look at the results

```bash
qa/e2e/scripts/report.sh
```

Then open **http://\<this-server\>:9323** in your browser. For every failed test you get a
screenshot, a video and a step-by-step trace. Raw files are in `qa/e2e/.run/results/`. Stop the
report server with Ctrl+C.

## 5. Check by hand (cross-check)

After seeding (`qa/e2e/scripts/seed.sh` on its own re-seeds without running tests), open
**http://\<this-server\>:5174** and sign in with any test account. Password for all of them:
`E2e-Test-Password-123` (test data only; change it in `e2e.env`).

| Login ID                            | Who                                                                                              | What to try                                                                                                                                                                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e.admin`                         | System administrator                                                                             | Administration menu; People → search "Temp Person" → bulk delete; settings export                                                                                                                                                                                                      |
| `e2e.notstarted`                    | Worked through the night, has not pressed Start today                                            | Catch-up → **It's correct – I kept working** → Overview shows the timecard running since 07:00                                                                                                                                                                                         |
| `e2e.started`                       | Worked through the night, pressed Start ~20 min ago                                              | Catch-up → **It's correct** → My timecard: today's session now starts at 07:00                                                                                                                                                                                                         |
| `e2e.late`                          | Forgot 4 days ago                                                                                | Catch-up → **It's correct** → the next day appears in Catch-up (07:00 → 07:00)                                                                                                                                                                                                         |
| `e2e.forgot`                        | Forgot yesterday, left at 19:00                                                                  | Catch-up → **Change exit time** 19:00 + reason → sent to e2e.admin for approval (sign in as e2e.admin → Regularisation approvals)                                                                                                                                                      |
| `e2e.overtime`                      | 18 h through the 07:00 cutoff 6 days ago (5 h the next day); 15 h three days ago                 | Catch-up → **Extra hours** → **Send comp off & carry-forward** (1 day + 2 h carried); e2e.admin approves it under **Comp off approvals** and grants the 15 h day on **Administration → Overtime & comp off**                                                                           |
| Lina Lifecycle (E2ELIF01, no login) | Added from Active Directory; **Attendance (LOP): Not counted**. The office **E2E Studio** exists | People → filter **Attendance (LOP) = Not counted** → tick her → **Change… → Start counting attendance (LOP)**, **Set location**, **Set Inactive** (password) and **Activate**; Administration → **Departments & approvers → Add department / Rename**, then People → Edit → Department |
| Ravi Review (E2EREV01, no login)    | Counted for attendance; has an **LOP** day on the last weekday before yesterday                  | Attendance details → choose that day (or This month) → **Issues = LOP** → click Ravi → **Remind to explain this day**, then **Present** with a reason → **Save correction**; switch to **Muster** to see **P** with a dot, and **Export muster**                                       |

Re-seed any time to start over: `qa/e2e/scripts/seed.sh`.

To see exactly what was saved (sessions and regularisations, in India time):

```bash
qa/e2e/scripts/show-data.sh
```

After a full test run it looks like this (dates depend on the day you run it):

```
login            work date   started           stopped           status        continued
e2e.notstarted   2026-12-09 2026-12-09 09:00  2026-12-10 07:00  completed
e2e.notstarted   2026-12-10 2026-12-10 07:00  -                 running       yes
e2e.started      2026-12-09 2026-12-09 09:00  2026-12-10 07:00  completed
e2e.started      2026-12-10 2026-12-10 07:00  -                 running       yes
e2e.late         2026-12-06 2026-12-06 09:00  2026-12-07 07:00  completed
e2e.late         2026-12-07 2026-12-07 07:00  2026-12-08 07:00  auto_stopped  yes
e2e.forgot       2026-12-09 2026-12-09 10:00  2026-12-10 07:00  auto_stopped

Regularisations
e2e.forgot  2026-12-09  exit  2026-12-09 19:00  pending_manager
```

Read it as: yesterday ends at 07:00 and today continues from exactly 07:00 (`continued yes`);
the late answer created the next day 07:00 → 07:00, waiting in Catch-up; the forgotten one waits
for the manager's approval of a 19:00 exit.

## 6. Stop the test copy

```bash
qa/e2e/scripts/stop-stack.sh
```

The test database stays until the next seed (which wipes it). It holds only made-up test data.

---

## Large demo data (try pages at real size)

`qa/e2e/scripts/demo.sh` builds a separate database, `gnomon_demo_e2e`, from `data/users.csv`. It holds every person in the file and about three months of biometric and access-card punches: on time, late, early out, missed punches, absences, and some work-from-home sessions. The real attendance calculation then runs for every person and day (about 4 minutes). It then serves the **production** build of the website on http://127.0.0.1:5274, so speed is what users see.

| Command                        | What it does                                   |
| ------------------------------ | ---------------------------------------------- |
| `qa/e2e/scripts/demo.sh`       | Rebuild the demo data, then start the site     |
| `qa/e2e/scripts/demo.sh start` | Start the site again on the existing demo data |
| `qa/e2e/scripts/demo.sh stop`  | Stop the site                                  |

Sign in as **demo.admin**, with the same password as the test accounts. Options: `DEMO_DAYS=92` sets the length of history; `DEMO_USERS_CSV=/path/users.csv` uses another file. The demo uses its own database and ports (API 4200, site 5274) and never touches the real database or the test stack.

### Overtime situations for balajid

`qa/e2e/scripts/demo-overtime.sh` adds three long days for `balajid` to the demo database: 25 h without stopping (18 h + 7 h across the 07:00 cutoff), 15 h in one day, and a 24 h day (15 h over the normal day). Sign in as `balajid` (same password as `demo.admin`) and open **Catch-up**; `demo.admin` approves. Run the script again to start over, also after rebuilding the demo data.

## What each test checks

| File                               | Checks                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-administration-layout.spec.ts` | Administration has the six groups and every page opens with its title (desktop menu and phone drop-down); the old Leave policy menu item is gone; `/leave-policy` and old `?section=` links open the right new page; an employee does not see Administration                                                                                                                              |
| `02-timecard-continuation.spec.ts` | Timecard left running → Catch-up. **It's correct**: day ends 07:00 and today runs from 07:00 (not started yet); today's session moved back to 07:00 (already started); next day asked about again (answered late). **Change exit time**: a pending regularisation with the chosen exit time                                                                                               |
| `03-people-bulk-delete.spec.ts`    | Bulk delete needs DELETE typed and your password; a wrong password changes nothing; only the selected people are removed                                                                                                                                                                                                                                                                  |
| `04-settings-export.spec.ts`       | Settings export downloads a `gnomon-site-preferences-YYYY-MM-DD.json` file with no passwords in it                                                                                                                                                                                                                                                                                        |
| `05-roles-permissions.spec.ts`     | Roles & permissions: built-in roles and the three automatic rules are listed (Approver 1 rule covers Eva, who manages Farhan); a custom role is created with two permissions; Check access explains Farhan (Employee by rule) and Eva (System Administrator + Approver 1 rule), and "Who can" lists Eva for Roles & permissions                                                           |
| `06-approvers.spec.ts`             | People page: Farhan shows Eva as Approver 1 (Dept); Farhan and Nikhil are set to Lata by hand and kept (Manual + lock), Lata becomes Farhan’s reporting manager, the "Approvers from: Kept as it is" filter shows only them, and "Back to the department" resets both                                                                                                                     |
| `07-overtime.spec.ts`              | Omar sends comp off and carry-forward from Catch-up in one click (a carry-forward regularisation of 7 h is created for the next day); Eva approves the comp off (1 day credited); the Overtime page lists the 15 h day as Not requested and Eva grants 1 day for it; Export to Excel downloads a CSV; Overtime settings save an 8 h day with automatic grants and go back to the defaults |
| `08-people-lifecycle.spec.ts`      | Lina shows as Not counted and the Attendance (LOP) filter finds her; ticking her and choosing Start counting counts her from today; Set location moves her to E2E Studio; Set Inactive asks for the password and records today as her deactivation day; Activate brings her back; a department is added, renamed, and chosen for her on People → Edit                                     |
| `09-attendance-review.spec.ts`     | A from–to range with the LOP issue filter finds Ravi's day; the day panel reminds him (one notification) and marks the day Present with a reason (saved as an HR correction that the calculation keeps); the muster shows P for that day, search narrows people, a cell opens the day, This month changes the range in the address, and Export muster downloads a CSV                     |

Each timecard test also reads the database to confirm the exact times saved (07:00 India time).

## Rules and limits

- **Run after 07:30 India time.** The workday starts at 07:00; the seed refuses to run earlier
  because "today" and "yesterday" would be ambiguous.
- Tests run one at a time (they share one seeded database). Always run through `run-tests.sh`
  (or re-seed) before a new run: the tests change the data.
- Ports 4100 and 5174 must be free. Change them (and the database name) in
  `qa/e2e/e2e.local.env` (copy `e2e.env`), e.g. `E2E_WEB_PORT=5175`.
- Active Directory sync is not covered: the test copy has no directory configured.
- If MongoDB restarts during a run (it currently does that by itself on this server), tests fail
  with connection or time-out errors: wait a minute and run again.

## Troubleshooting

| Symptom                                                                | Fix                                                                          |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `The test stack is not running`                                        | `qa/e2e/scripts/start-stack.sh`                                              |
| `api did not start`                                                    | Read `qa/e2e/.run/api.log`; usually MongoDB is down or port 4100 is in use   |
| `Refusing to run: MONGODB_URI must point at a database ending in _e2e` | Fix `E2E_MONGODB_URI` in `e2e.local.env`                                     |
| `Run the seed after 07:30 India time`                                  | Wait, then re-run                                                            |
| `Executable doesn't exist ... chromium`                                | `qa/e2e/scripts/setup.sh`                                                    |
| Chromium fails with `error while loading shared libraries`             | An admin runs `sudo npx playwright install-deps chromium`                    |
| Sign-in fails in a test                                                | Re-seed (`qa/e2e/scripts/seed.sh`); a previous run may have changed the data |

## Files

```
qa/e2e/
  RUNBOOK.md                this file
  e2e.env                   ports, test database, test password (override in e2e.local.env)
  playwright.config.ts      browsers/screens, timeouts, report location
  vite.e2e.config.ts        serves the website on 5174, talking to the test API on 4100
  seed/seed-e2e.ts          creates the test people and timecards (wipes gnomon_e2e first)
  scripts/                  setup, start-stack, stop-stack, seed, run-tests, report, show-data
  tests/                    the tests (helpers.ts: sign-in and database checks)
  .run/                     logs, results and reports (not committed)
```

To add a test, copy one of the files in `tests/`, use `signIn(page, 'e2e.admin')` from
`helpers.ts`, and add any people or data it needs to `seed/seed-e2e.ts`.
