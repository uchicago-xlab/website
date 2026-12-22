# AI Safety @ UChicago team tracker

A task tracker for the group's teams (Exec, Marketing, Events, Fellowships, Research). It works like a lighter Asana: every task has an owner, a timeline, steps, docs, notes and a running log of updates. It is built so that people actually keep it up to date and can hold each other accountable.

It has no build step and no server to pay for. The browser app is plain HTML/CSS/JS. The "real" deployment runs on **Google Apps Script**: data goes into a Google Sheet, everyone signs in with their UChicago Google account, Drive files are created for you, and Slack gets the notifications.

- **Try it now:** open `tracker/index.html` in a browser. Once this branch is merged, it is also at `/tracker/` on the Pages site. This is **demo mode**: sample people and tasks, saved only in your browser. Click your name (bottom left) to see the tracker as an exec member, a team lead or a member.
- **Deploy it for the group:** see [Deploying](#deploying-15-minutes) below.

## What's in it

| Area | What it does |
| --- | --- |
| **My work** | Your tasks grouped by Overdue / Today / Next 7 days / Later. **Needs your attention** lists people waiting on your help, steps assigned to you on other people's tasks, and your tasks that need a check-in. |
| **Inbox** | Assignments, @mentions, help requests, nudges and check-ins that involve you. With Slack on, these also arrive as DMs. |
| **Dashboard** | Accountability view for exec and leads. Each team gets a health card (on track / at risk / off track), plus a table of everything overdue, blocked, unowned, off track or stale. It also shows open help requests (oldest first) and each person's workload. Has one-click **Nudge** and **Take it** buttons. |
| **Team pages** | Overview (about, projects with progress, people and their load, team docs, checklists), plus **List**, **Board** (drag between statuses) and **Timeline** (drag bars to reschedule; drag the right edge to change the due date). |
| **Task panel** | Owner, collaborators, status, dates, team, project, priority and health. Also: notes (markdown), **steps** (each with an assignee and due date; drag to reorder), **docs & links** (one-click new Google Doc/Sheet/Slides/Form/folder), **help requests**, **check-ins**, and comments with @mentions. |
| **Docs & checklists** | Shared docs pinned per team ("where's the budget sheet?"), every file attached to any task, and reusable **checklists** (speaker event, marketing campaign, fellowship cohort launch, research kickoff, onboarding, quarter retro). Step due dates are counted back from the task's due date. |
| **Help & guide** | A searchable in-app guide (sidebar → Help & guide). The **?** button on every page opens the section about that page. New people get a short **Getting started** checklist on My work, and the welcome dialog offers a 5-minute tour. Exec and leads can **Copy invite message** in Settings → People. |
| **People** | Roster by team, with each person's open and overdue tasks. Exec and leads can add people or paste in a whole roster. |

### The accountability loop

The design is built around four habits. They're shown to everyone on first visit:

1. **One owner and a due date per task.** Unowned tasks are flagged on the dashboard and team pages.
2. **Weekly check-ins.** A one-line *on track / at risk / off track* update. After 7 days without one, the task is flagged as stale: it shows on the owner's *My work*, the team's daily Slack digest, and the dashboard.
3. **Ask for help in the task.** The person gets a Slack DM, and the request sits at the top of their *My work* until they mark it resolved. Blocked tasks ping the team lead and post to the team channel.
4. **Docs and notes live in the task**, so next year's board inherits them.

Anyone can **nudge** an owner (once every 12 hours per task) to ask for an update, and every change is logged with who made it.

### Bulk import

On any team or project page, click **Import tasks** (or search `/` → "import") and paste a list. A preview shows exactly what will be created, flags anything it couldn't understand, and lets you untick rows before you import. **Undo** in the confirmation removes the whole batch.

- **One task per line**, using the quick-add shortcuts: `Book Ida Noyes @grace #events !high due jan 8`.
- **More details after ` | `:** `project: …` (created if it doesn't exist yet), `checklist: …` (its steps are added, dated from the due date), `start: …`, `status: …`, `notes: …`.
- **Steps:** indent a line under a task, or start it with `-`. Steps take `@owner` and `due …` too.
- **From a spreadsheet:** copy the cells *including a header row*. Recognized columns are Task, Owner, Due, Start, Priority, Status, Team, Project, Checklist, Notes and Steps (separate steps with `;`).
- Owners can be written as a first name, full name, email, or the start of an email (`@jackie`).
- Tasks whose title already exists on that team start unticked, so pasting the same list twice doesn't duplicate anything.
- "Don't send Slack notifications" is ticked by default. Owners still see the tasks in their Inbox and My work, but nobody gets a burst of DMs.

```
Speaker event: evals talk @diego due jan 21 | project: Speaker Series | checklist: Speaker event
    Confirm the room @hannah due jan 10
    Order pizza due jan 20
Draft newsletter @jackie due fri | notes: Include the application link
```

### Adding tasks with Claude

You can ask Claude to add or change tasks, for example "add the Winter posting calendar as marketing tasks", "make Kailee the owner of the Jan 27 research post", or "add a check-in on the RSO fair post saying the date is still TBD". It works from any Claude that has **Google Drive** connected under the same UChicago account (claude.ai, the Claude apps, or Claude Code). No API keys are involved.

How it works:
1. Claude writes a small request file (`something.request.json`) into a private **Claude inbox** folder in Drive.
2. Every minute the tracker picks it up. Google records who created the file, so the changes are made **as that person, with their permissions**, and show up in the activity log like any other edit. Only people on the roster can do anything.
3. The tracker writes `something.result.json` back, with task links or the reason something was refused. It also keeps `tracker-snapshot.json` in the folder up to date: teams, people, projects, checklists and open tasks, plus the request format. Claude reads the snapshot to use the right names and to skip duplicates.

Requests don't send Slack notifications unless they say `"notify": true`.

**Turning it on (once, about 2 minutes):** in the Apps Script editor, pick **`setupClaudeBridge`** in the function menu and click **Run**. It creates the folder, the first snapshot, and the 1-minute trigger, and the log shows the folder link. **Settings → Integrations → Claude** shows whether it's on.

**Letting others use it:** the folder is private to you. Share it as **Editor** with anyone whose Claude should be able to make changes. They can still only do what the tracker already lets them do. If you'd like to stop someone, unshare the folder.

Supported request actions: `createTask` (with owner, collaborators, dates, priority, status, project, checklist, notes, steps and links), `updateTask`, `addSteps`, `completeStep`, `comment`, `checkin`, `requestHelp`, `addLink`, `createProject`, `createChecklist` and `deleteTask`. The exact format is in `Code.gs` and in the snapshot's `instructions`.

### Feedback button

Every page has a **Feedback** button in the bottom-right corner, also under the task panel's ⋯ menu and in search (`/` → "feedback"). People pick *Something's broken*, *Idea*, *Confusing* or *I like this* and write a note. The report automatically includes the page they were on, the open task, their browser and screen size, and any errors the app hit recently, so bug reports are useful without anyone knowing how to write one. They can untick that box.

In the deployed tracker, each submission:

- is saved to a **feedback** tab in the data spreadsheet, and shows up for exec under **Settings → Feedback**, where it can be marked done
- is **emailed** to `FEEDBACK_EMAIL`. `setup` sets this to the deploying account; change it in Script properties, and use commas for several people. Replying to the email answers the person who sent it.
- is sent as a **Slack DM** to those same people if Slack is connected, or posted to `FEEDBACK_SLACK_CHANNEL` if you set one
- *optionally* becomes a **GitHub issue** labelled `tracker-feedback`. This is for bugs and ideas, not praise. Turn it on with `GITHUB_TOKEN` (a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with *Issues: read and write* on just this repo) and `GITHUB_REPO` (`uchicago-xlab/website`). This repo is public, so these issues are too. The issue leaves out the person's name and the task title (those stay in the private log) and neutralizes `@` handles.

To have Claude work through the reports, open a Claude Code session on this repo and ask it to fix the open `tracker-feedback` issues. Or paste the entries from Settings → Feedback into the chat. In demo mode, feedback is kept in your browser and listed in Settings.

### Shortcuts

- **Quick add** (in any list) understands `Book Ida Noyes @hannah #events !high due fri`. That means owner `@name`, team `#team`, priority `!low|!med|!high|!urgent`, and a due date (`due today`, `due tomorrow`, `due fri`, `due next mon`, `due 12/5`, `due dec 5`, `due in 3 days`). The same syntax works when you add a step.
- Keys: `N` new task · `/` or `⌘K` search everything · `G` then `H`/`I`/`D`/`A`/`P`/`C` to jump between pages · `Esc` closes things · `⌘/Ctrl+Enter` sends a comment · `?` shows the full list.

### Roles and permissions

Everyone can **see** everything (transparency is the point), comment, ask for help and nudge.

| | Exec | Team lead | Member |
| --- | --- | --- | --- |
| Edit tasks | all teams | own team(s) | own team(s), plus tasks they own, created or collaborate on |
| Delete tasks | any | own team | ones they created |
| Projects | any | own team | create in own team |
| People | add or edit anyone, set roles | add or edit members of their team | edit own profile |
| Teams (names, Slack channels, Drive folders) | ✓ | | |

Anyone can tick off a step assigned to them, on any task. The rules live in `core.js`, which runs both in the browser and on the server, so the server enforces exactly what the UI shows.

## Deploying (≈15 minutes)

You need a UChicago Google account. Ideally use a **shared group account** (for example an exec@ account), not a personal one, so the tracker doesn't break when someone graduates. Everything runs as that account.

1. **Create the Apps Script project.** Go to <https://script.google.com> → *New project*, and name it "AI Safety Tracker".
2. **Add the files** from `tracker/apps-script/`:
   - Replace the default `Code.gs` contents with `Code.gs`.
   - *Files → + → Script*, named `Core`, with the contents of `Core.gs`. Do the same for `Seed` with `Seed.gs`, and for `Slack` with `Slack.gs`.
   - *Files → + → HTML*, named `Index`, with the contents of `Index.html`.
   - *Project Settings → "Show appsscript.json manifest file in editor"*, then replace `appsscript.json` with ours.

   Or, with [clasp](https://github.com/google/clasp):

   ```bash
   npm install -g @google/clasp
   ```

   ```bash
   clasp login
   ```

   ```bash
   clasp create --type webapp --title "AI Safety Tracker" --rootDir tracker/apps-script
   ```

   `clasp create` replaces our manifest with a default one, so restore it before pushing:

   ```bash
   git checkout tracker/apps-script/appsscript.json
   ```

   ```bash
   clasp push
   ```

3. **Run setup.** In the editor, pick `setup` in the function menu and click **Run**, then approve the permissions. (Use `setupWithSampleData` instead if you want the demo tasks for a trial run.) Setup:
   - creates the **"AI Safety Tracker data"** spreadsheet
   - creates an **"AI Safety Tracker files"** Drive folder and shares it with uchicago.edu
   - seeds the teams, checklists and shared docs
   - adds *you* as exec
   - installs the daily and weekly Slack triggers

   The links appear in the execution log.
4. **Deploy.** *Deploy → New deployment → Web app*: **Execute as: Me**, **Who has access: Anyone within University of Chicago**. Copy the web app URL. That is the tracker. Then add it as a script property named **`APP_URL`** (*Project Settings → Script properties*). Otherwise Google may hand out the editor-only `/dev` link in Slack messages and "Copy link".
5. **Load the roster.** Open the URL, go to *Settings → People → Import roster*, and paste one line per person: `Name, email, role, teams, title` (role is `exec`, `lead` or `member`; separate several teams with `;`). Tick "remove the sample people".
   > I couldn't reach uchicagoaisafety.com/leadership from the build environment, so the roster ships with **placeholder names**. Copy the real leadership list into the import box. Emails are what connect people to their Google sign-in and their Slack account.
6. **Share the link.** Pin it in Slack and in each team channel's bookmarks. Anyone else at UChicago who opens it can add themselves as a member (set `JOIN_MODE` to `closed` to allow only people you've imported).

### Connect Slack

1. Go to <https://api.slack.com/apps> → *Create New App → From a manifest*, pick your workspace, choose the **YAML** tab and paste the manifest below. (Your workspace admin may need to approve the app.)
2. *Install App → Install to Workspace* and copy the **Bot User OAuth Token** (`xoxb-…`).

```yaml
display_information:
  name: AI Safety Tracker
  description: Task reminders, help requests and digests from the team tracker
  background_color: "#800000"
features:
  bot_user:
    display_name: Tracker
    always_online: false
  app_home:
    home_tab_enabled: false
    messages_tab_enabled: true
    messages_tab_read_only_enabled: true
oauth_config:
  scopes:
    bot:
      - chat:write
      - chat:write.public
      - users:read
      - users:read.email
      - im:write
      - channels:history
      - groups:history
      - reactions:read
      - reactions:write
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

The app is called "AI Safety Tracker", but the bot's **display name** is "Tracker". That's the name Slack's `/invite` searches.
3. In Apps Script, go to *Project Settings → Script properties → Add*: `SLACK_BOT_TOKEN` = the token.
4. In the tracker, open *Settings → Teams → Edit* and paste each team's **Slack channel ID**. (In Slack: open the channel → click its name → the ID is at the bottom of *About*.) Private channels also need the bot invited: type `/invite @` followed by the bot's **display name** (`/invite @Tracker` with the manifest below), or click the channel name → **Integrations** → **Add an App**. Public channels need no invite.
5. Click *Settings → Integrations → Send a test message*.

What gets sent:

- **DMs** when you're assigned a task or step, @mentioned, nudged, or asked for help, and when someone resolves your help request or comments on your task. DMs are **bundled** (updates within ~2 minutes arrive as one message). They go out around the clock unless you set optional quiet hours (`QUIET_HOURS`). Each person can choose *everything*, *important only*, *daily digest only* or *off* in Settings → Edit profile.
- **Team channel posts** when a task is blocked or checked in as at risk or off track. Posts about the same task go in one thread.
- **"Done" posts** (✅ … finished …, with the completion note if one was added) go to a shared wins channel. Set it under Settings → Integrations; if none is set, they go to the team channel. They go out ~2 minutes after completion, so a note added right afterwards is included.
- **8am daily DM** (off by default; exec turns it on in Settings → Integrations) with your overdue, due-today and due-soon tasks, help requests waiting on you, and tasks that need a check-in. Plus a daily team check of overdue, blocked, unowned and stale tasks (quiet days are skipped) and a Monday summary. In Settings → Integrations, exec chooses where those two go: each team's channel (weekly: exec's), one channel for everything, or off.
- **Monday 9am summary** for exec, posted to the Exec team's channel.

**Turning Slack messages into tasks.** In Settings → Teams → Edit, turn on **Let people add tasks from this channel** for any team channel, and type `/invite @Tracker` in that channel. The bot can only read channels it has been invited to. For shared channels that aren't one team's (e.g. #general, #leadership), add them under **Settings → Integrations → Other channels** with a default team. Claude files each task under the team it's clearly about, otherwise the default. The bot only acts when asked:

- Mention **@Tracker** in a message, reply **@Tracker** in a message's thread, or react **📥** (inbox tray) to any message. The bot replies **in that message's thread** with a draft task (title, team, owner, due date) and adds ✅ and ❌ reactions.
- With `ANTHROPIC_API_KEY` set (a Claude API key from console.anthropic.com, added in Script properties), Claude writes the draft and reads replies in the thread ("Grace, by next Friday") to fill in details. The draft message is updated in place, not reposted. Without a key, the message text becomes the title.
- **✅** adds the task, created as the person who reacted, with their permissions, a link to the Slack thread and the original message in the notes. **❌** deletes the draft. Untouched drafts disappear after 3 days.
- Claude only sees messages someone asked the bot about, their thread replies, and the roster's names and titles (no emails). Requests use `claude-opus-5-5` at low effort, with server-side refusal fallbacks enabled. Set `CLAUDE_MODEL` to use a different model.

**Reports on demand.** Type `@Tracker report` (or `status`, `summary`) in any team channel the bot is in, even one where adding tasks is off. The bot replies in a thread with that team's overdue, blocked, waiting-on-help, due-in-7-days, no-owner and no-check-in tasks, with links. In a shared channel, or in the reports channel set in Settings, it reports on every team. `@Tracker report marketing` or `@Tracker report all` picks the teams anywhere. It also works as a thread reply. Reports never call Claude and never create drafts. Longer messages that start with "report" ("@Tracker report the budget to SGFC by Friday") are treated as tasks.

A worker checks Slack every minute (`slackWorker`, installed by `installTriggers`), so expect up to a minute's delay. Adding the 4 history and reaction permissions to an existing app: paste the updated manifest under *App Manifest*, then click **Reinstall to Workspace**. The token stays the same.

People are matched to Slack by email. If someone's Slack email differs, they can add their Slack member ID in their profile. Prefer something simpler? Set `SLACK_WEBHOOK_URL` (an [incoming webhook](https://api.slack.com/messaging/webhooks)) instead of the bot token, and everything goes to one channel with names in the text.

### Google Drive

- **New Google file** in any task creates a Doc, Sheet, Slides or Form inside that task's own folder, creates the folder if needed, and attaches both. Folders are organized as `AI Safety Tracker files / <Team> / <Task>`.
- To use existing team folders, paste each team's Drive folder link in *Settings → Teams*. New task folders then go inside it.
- Better still, put the root folder in a **Shared Drive** (so files belong to the group, not a person) and set the `DRIVE_FOLDER_ID` script property to it.
- Paste any Drive link into a task and the tracker fills in the file's real name, if the deploying account can see it.

### Script properties

| Property | Default | Meaning |
| --- | --- | --- |
| `SPREADSHEET_ID` | set by `setup` | where data lives |
| `DRIVE_FOLDER_ID` | set by `setup` | root folder for task files |
| `ALLOWED_DOMAIN` | `uchicago.edu` | only these accounts get in |
| `JOIN_MODE` | `open` | `open`: anyone in the domain can add themselves as a member. `closed`: only people on the roster. |
| `SLACK_BOT_TOKEN` | – | turns on Slack DMs and channel posts |
| `SLACK_WEBHOOK_URL` | – | alternative single-channel Slack (no batching, threads or to-do capture) |
| `SLACK_EXTRA_CHANNELS` | – | shared channels where people can add tasks. Set it from Settings → Integrations → Other channels. |
| `SLACK_WINS_CHANNEL` | – | channel ID for "done" posts. Set it from Settings → Integrations. |
| `QUIET_HOURS` | off | optional, e.g. `22-8`: hold Slack DMs during these hours (Chicago time) |
| `ANTHROPIC_API_KEY` | – | lets the Slack bot use Claude to write task drafts and read thread replies |
| `CLAUDE_MODEL` | `claude-opus-5-5` | model the Slack bot uses |
| `APP_URL` | – | the web app's `/exec` link. Set it so links in Slack, Claude results and "Copy link" work for everyone. |
| `CLAUDE_FOLDER_ID` | set by `setupClaudeBridge` | the Drive folder Claude writes requests to |
| `UPDATE_BRANCH` | `main` | the branch **Update tracker** pulls from. |
| `SLACK_DAILY_DMS` | off | `on` sends each person an 8am DM of their tasks. Set it from Settings → Integrations. |
| `SLACK_REPORTS_CHANNEL` | – | where the daily team check and weekly summary go: empty = team channels, `off`, or one channel ID. Set it from Settings → Integrations. |
| `DIGEST_HOUR` | `8` | daily digest hour (Chicago time). Re-run `installTriggers` after changing it. |
| `FEEDBACK_EMAIL` | the deploying account | who receives Feedback-button reports (comma-separated) |
| `FEEDBACK_SLACK_CHANNEL` | – | post feedback to this channel instead of DMing `FEEDBACK_EMAIL` |
| `GITHUB_TOKEN`, `GITHUB_REPO` | – | also file bugs and ideas as public GitHub issues labelled `tracker-feedback` |

## Changing the code

Source files are in `tracker/`:

- `core.js`: data model, permissions and every change (shared by browser and server)
- `seed.js`: teams, sample roster, checklists, demo tasks
- `app-util.js`: helpers, icons, markdown, popovers, modals
- `app-views.js`: pages
- `app-panel.js`: task panel and dialogs
- `app-feedback.js`: Feedback button, dialog and the exec feedback inbox
- `app-import.js`: bulk task import
- `app-main.js`: state, sync, routing, events
- `tracker.css`

`tracker/apps-script/Code.gs` is the server.

### Updating the live tracker

Merge changes to `main`, then an exec clicks **Settings → Integrations → Tracker updates → Update tracker** (or runs `updateFromGitHub` in the Apps Script editor). It downloads `apps-script/*` from one commit on `main`, replaces the project's code, makes a new version and points the live deployment (the one in `APP_URL`) at it. The link stays the same and nobody copies files.

One-time setup: turn on **Google Apps Script API** at https://script.google.com/home/usersettings, set `APP_URL`, and run `updateFromGitHub` once in the editor to approve the two extra permissions (`script.projects`, `script.deployments`). If an update adds new permissions, run it from the editor once more to approve them. Reload the Apps Script editor after an update before editing there, or saving will put the old code back.

If the update says the script's **Google Cloud project** doesn't have the Apps Script API on, the script is still on Google's hidden default project, which can't turn it on. Link it to a project you own (about 10 minutes, all in the browser):

1. At https://console.cloud.google.com, signed in with your UChicago account, create a project (e.g. "AI Safety Tracker").
2. *APIs & Services → Library → Apps Script API → Enable.*
3. *Google Auth Platform* (or *OAuth consent screen*) → *Get started*: app name "AI Safety Tracker", your email, Audience **Internal**, then create.
4. Copy the **project number** from the project's dashboard.
5. In Apps Script: *Project Settings → Google Cloud Platform (GCP) Project → Change project*, paste the number, *Set project*.
6. Run `updateFromGitHub` again and approve the permissions.

If UChicago doesn't let you create Cloud projects, ask IT, or keep updating by hand (below).

Properties: `UPDATE_BRANCH` (default `main`), `UPDATE_REPO` (default `uchicago-xlab/website`). Don't use *Deploy → New deployment* for updates: it creates a new link.

### Editing by hand

After editing, rebuild the Apps Script bundle and push:

```bash
python3 scripts/build-tracker.py
```

```bash
clasp push
```

Then go to *Deploy → Manage deployments → Edit → Version: New version*. The URL stays the same. `Index.html`, `Core.gs` and `Seed.gs` in `apps-script/` are generated: edit the sources, not them. `Code.gs`, `Slack.gs` and `appsscript.json` are edited directly.

## How it works, and its limits

- The browser applies each change instantly, then sends it to the server. The server re-runs the same `applyOp` under a lock, saves the row, and sends Slack messages. If the server rejects a change, the browser rolls it back. Other people's changes arrive every 20 seconds, and when the tab regains focus.
- Each task is one row in the sheet: readable columns plus a JSON column. Exec can open the spreadsheet from *Settings*. *Settings → Export* downloads everything as JSON. Deleted items are only flagged, so they can be recovered from the sheet.
- Google limits a cell to 50,000 characters, so a task's activity log keeps its most recent ~300 entries. Long documents belong in a linked Google Doc anyway.
- Apps Script quotas (about 20,000 Slack calls a day, and around 30 people saving at the same moment) are far above what a student org needs. Hundreds of tasks per quarter are fine. If you ever outgrow it, `core.js` and the UI can sit on a real database unchanged.
- Board drag-and-drop uses the browser's native drag, which phones don't support. On a phone, change status from the task panel.
