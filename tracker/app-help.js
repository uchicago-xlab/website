/* Tracker help: the "Help & guide" page, per-page "?" links, the getting-started card on
   My work, and the invite message for exec/leads. */
(function (App) {
  'use strict';
  var C = App.C, esc = App.esc, icon = App.icon, A = App.actions;

  function k(s) { return '<kbd>' + esc(s) + '</kbd>'; }
  function go(hash, label) { return '<a href="' + hash + '">' + label + '</a>'; }
  function table(rows, head) {
    return '<table class="table help-table">' + (head ? '<thead><tr>' + head.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr></thead>' : '') +
      '<tbody>' + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
  }

  /* Each section: id, title, icon, body (HTML). `admin` sections are for exec and team leads. */
  var SECTIONS = [
    {
      id: 'start', title: 'Start here', icon: 'star', body: function () {
        return '<p>This tracker is where every team keeps its tasks, timelines, checklists, docs and notes, so nothing lives only in someone’s DMs and everyone can see where things stand.</p>' +
          '<h4>The four habits</h4><ol class="help-list">' +
          '<li><b>Every task has one owner and a due date.</b> Collaborators can help, but one person is accountable. Tasks without an owner are flagged.</li>' +
          '<li><b>Post a check-in each week</b> on every task you own: <i>on track</i>, <i>at risk</i> or <i>off track</i>, plus one line. After ' + C.STALE_DAYS + ' days without one, the task is flagged for your lead.</li>' +
          '<li><b>Stuck? Click “Ask for help” in the task.</b> The person gets a Slack DM, and the request stays at the top of their My work until it’s resolved.</li>' +
          '<li><b>Put docs, links and notes in the task</b>, not in DMs, so the next person (and next year’s board) can find them.</li></ol>' +
          '<h4>Your first 10 minutes</h4><ol class="help-list">' +
          '<li>Open ' + go('#/settings', 'Settings') + ' and check your name, title and teams. If Slack DMs don’t reach you later, add your Slack member ID there.</li>' +
          '<li>Open ' + go('#/home', 'My work') + '. Everything assigned to you is there, grouped by when it’s due.</li>' +
          '<li>Open your team’s page from the sidebar to see what everyone is working on.</li>' +
          '<li>Open one of your tasks and post a check-in (the <b>Check-in</b> tab under “Updates & comments”).</li>' +
          '<li>Add something you’re working on with quick add, e.g. <code>Draft newsletter due fri</code>.</li></ol>';
      }
    },
    {
      id: 'my-work', title: 'My work', icon: 'home', body: function () {
        return '<p>' + go('#/home', 'My work') + ' is your home page. It shows every task you <b>own</b>, <b>collaborate on</b>, or have a <b>step assigned</b> in, grouped into Overdue, Due today, Next 7 days, Later and No due date.</p>' +
          '<ul class="help-list"><li>The four numbers at the top are clickable shortcuts: overdue tasks, tasks due within 7 days, people waiting on your help, and your tasks that need a check-in.</li>' +
          '<li><b>Needs your attention</b> (on the right) lists help requests sent to you, steps you’ve been assigned on other people’s tasks, tasks waiting on someone else’s help, and tasks of yours with no recent check-in.</li>' +
          '<li>Tick the circle next to a task to mark it complete. You get a few seconds to undo.</li></ul>';
      }
    },
    {
      id: 'tasks', title: 'Working on a task', icon: 'checklist', body: function () {
        return '<p>Click any task to open its panel on the right. Everything about the task lives there.</p>' +
          table([
            ['<b>Owner</b>', 'The one person accountable. Click <b>I’ll take it</b> on unowned tasks.'],
            ['<b>Collaborators</b>', 'People helping. The task shows up in their My work too.'],
            ['<b>Completing</b>', '<b>Mark complete</b> asks for an optional note (“what got done?”), which is shared in the Slack done message. Ticking the circle in a list completes it in one click, and offers <b>Add a note</b>.'],
            ['<b>Status</b>', App.statusPill('todo') + ' ' + App.statusPill('doing') + ' ' + App.statusPill('blocked') + ' ' + App.statusPill('review') + ' ' + App.statusPill('done') + '<br><span class="muted">Marking a task Blocked alerts the team lead. In review alerts the lead and whoever requested it.</span>'],
            ['<b>Dates</b>', 'Due date is required in practice. Start date is optional and only places the task on the Timeline.'],
            ['<b>Health</b>', 'Set by the latest check-in: on track, at risk or off track.'],
            ['<b>Notes</b>', 'Click to edit. Supports <b>**bold**</b>, lists starting with <code>-</code>, and links. Saves when you click away.'],
            ['<b>Steps</b>', 'Break the work down. Each step can have its own person and due date. Type <code>Book room @hannah due fri</code> to set both at once. Drag the handle to reorder. <b>Add checklist</b> adds a reusable list of steps.'],
            ['<b>Docs & links</b>', 'Paste any link to attach it. <b>New Google file</b> creates a Doc, Sheet, Slides or Form in the task’s own Drive folder.'],
            ['<b>Updates & comments</b>', 'Comment, or @mention someone to loop them in (they get notified). Switch to the <b>Check-in</b> tab to post your weekly update.']
          ]) +
          '<p>At the top of the panel: <b>Mark complete</b>, <b>Ask for help</b>, <b>Nudge</b> (ask the owner for an update), the link icon (copy a link to the task, which opens straight to it), and ⋯ (duplicate, delete, report a problem).</p>' +
          '<p class="muted">If a task belongs to another team, you can still comment, ask for help and tick off steps assigned to you. Editing is for that team, the owner and collaborators.</p>';
      }
    },
    {
      id: 'checkins', title: 'Check-ins', icon: 'clock', body: function () {
        return '<p>A check-in is a one-line status update on a task you own. It’s the main way your lead and exec know how things are going without chasing you.</p>' +
          '<ol class="help-list"><li>Open the task and scroll to <b>Updates & comments</b>.</li><li>Click the <b>Check-in</b> tab, pick ' + App.healthPill('on') + ' ' + App.healthPill('risk') + ' or ' + App.healthPill('off') + ', and write what you did, what’s next, and anything in your way.</li><li>Click <b>Post check-in</b>.</li></ol>' +
          '<ul class="help-list"><li><b>When:</b> once a week per task you own (we suggest Fridays), and any time the health changes.</li>' +
          '<li><b>After ' + C.STALE_DAYS + ' days without one</b>, the task shows “No update” on the team page and dashboard, and appears in the daily Slack digest.</li>' +
          '<li>“At risk” and “off track” check-ins alert your team lead. That’s a good thing: it’s how you get help early.</li></ul>';
      }
    },
    {
      id: 'help-requests', title: 'Asking for help & nudging', icon: 'hand', body: function () {
        return '<h4>Ask for help</h4><p>Click <b>Ask for help</b> in a task, pick a person (your lead and exec are suggested), and say exactly what you need, e.g. “Can you approve the flyer copy by Thursday?”. They get a Slack DM, and the request sits at the top of their My work until one of you marks it resolved. You can also mark the task Blocked in the same step.</p>' +
          '<h4>Nudge</h4><p>If a task you care about has gone quiet, click <b>Nudge</b> to send its owner a friendly reminder to post a check-in. You can nudge a task once every ' + C.NUDGE_COOLDOWN_HOURS + ' hours. Leads and exec can nudge from the ' + go('#/dashboard', 'Dashboard') + ' too.</p>';
      }
    },
    {
      id: 'adding', title: 'Adding tasks', icon: 'plus', body: function () {
        return '<p>There are four ways to add tasks, from quickest to most powerful:</p>' +
          '<h4>1. Quick add</h4><p>Type in the <b>Add a task…</b> box at the top of any list and press Enter. Shortcuts work anywhere in the line:</p>' +
          table([
            ['<code>@grace</code>', 'owner (first name, full name, or the start of their email)'],
            ['<code>#events</code>', 'team'],
            ['<code>!high</code>', 'priority: <code>!low</code>, <code>!med</code>, <code>!high</code>, <code>!urgent</code>'],
            ['<code>due fri</code>', 'due date: <code>due today</code>, <code>due tomorrow</code>, <code>due next mon</code>, <code>due jan 8</code>, <code>due 1/8</code>, <code>due in 3 days</code>']
          ]) + '<p>Example: <code>Book Ida Noyes for kickoff @grace #events !high due jan 8</code>. Adding from a team or project page puts the task there automatically.</p>' +
          '<h4>2. The full form</h4><p>Press ' + k('N') + ' anywhere, or click <b>New task</b>. You can pick a project and start from a checklist.</p>' +
          '<h4>3. Import a list</h4><p>On a team or project page, click <b>Import tasks</b> and paste many tasks at once: one per line with the shortcuts above, extra details after <code> | </code> (<code>project:</code>, <code>checklist:</code>, <code>notes:</code>…), and indented lines as steps. You can also paste cells from a spreadsheet with a header row. You see a preview before anything is created, and can undo the whole batch.</p>' +
          '<h4>4. Ask Claude</h4><p>See ' + go('#/help?s=claude', 'Using Claude') + '.</p>';
      }
    },
    {
      id: 'task-views', title: 'Team & project pages', icon: 'board', body: function () {
        return '<p>Each team in the sidebar has its own page. Click a team to also see its projects underneath.</p>' +
          table([
            ['<b>Overview</b>', 'What the team does, its projects with progress, who’s on the team and how many open tasks each person has, pinned team docs, and anything overdue, blocked or stale.'],
            ['<b>List</b>', 'All tasks with filters: <b>Mine</b>, <b>No owner</b>, <b>Needs attention</b>, Open/Done/All, and <b>Group by</b> status, due date, owner, project or team.'],
            ['<b>Board</b>', 'Columns by status. Drag a card to change its status (on a computer; on a phone, change status in the task panel).'],
            ['<b>Timeline</b>', 'Tasks on a calendar by start and due date. Drag a bar to move it, or drag its right edge to change the due date. Diamonds are tasks with only a due date.']
          ]) +
          '<p><b>Projects</b> group related tasks, like a speaker series or a cohort. Create one from a team’s Overview, or with <code>project:</code> when importing. ' + go('#/all', 'All tasks') + ' shows every team’s work in one place.</p>';
      }
    },
    {
      id: 'inbox', title: 'Inbox & notifications', icon: 'inbox', body: function () {
        return '<p>Your ' + go('#/inbox', 'Inbox') + ' collects everything that involves you: assignments, @mentions, help requests, nudges, and at-risk check-ins on your team’s tasks. The red number in the sidebar is how many are unread.</p>' +
          '<h4>Slack</h4><ul class="help-list"><li><b>DMs</b> when you’re assigned a task or step, @mentioned, nudged, asked for help, or someone resolves your help request.</li>' +
          '<li><b>Team channel posts</b> when a task is blocked, completed, or checked in as at risk or off track.</li>' +
          '<li><b>8am daily DM</b>, if exec has turned it on, listing your overdue and due-soon tasks, help requests waiting on you, and tasks that need a check-in (skipped if there’s nothing).</li>' +
          '<li><b>“Done” posts</b> (with the completion note, if you add one) go to a shared wins channel, or to the team channel if none is set.</li>' +
          '<li><b>Monday summary</b> for exec.</li></ul>' +
          '<h4>Keeping it calm</h4><ul class="help-list"><li>DMs are bundled: several updates within a couple of minutes arrive as one message.</li><li>Choose how much you get in your profile (Settings → Edit profile → Slack notifications): everything, important only, just the daily digest (when it’s on), or off.</li><li>Channel posts about the same task go in one thread.</li></ul>' +
          '<h4>Turning Slack messages into tasks</h4><p>In channels where this is turned on (team channels like #events, plus any shared channels exec added), the bot only acts when asked:</p><ul class="help-list"><li>Mention <b>@Tracker</b> in a message (“@Tracker book Ida Noyes for the 21st”), or reply <b>@Tracker</b> in someone’s thread, or react <b>📥</b> (inbox tray) to any message.</li><li>The bot drafts a task <b>in that message’s thread</b>.</li><li>Answer its question in the thread (“Grace, by next Friday”) and the draft updates.</li><li>Click the <b>check mark</b> under the draft to add it (it’s added as you, with a link back to the Slack thread), or the <b>X</b> to dismiss it.</li></ul>' +
          '<h4>Reports on demand</h4><p>Type <b>@Tracker report</b> in any team channel the bot is in. It replies in a thread with that team’s overdue, blocked, waiting-on-help and due-this-week tasks, plus anything with no owner or no recent check-in. <b>@Tracker report marketing</b> or <b>@Tracker report all</b> works from any channel it’s in.</p>' +
          '<p class="muted">Bulk imports and Claude requests don’t send Slack messages unless asked to, so setting things up doesn’t flood anyone.</p>';
      }
    },
    {
      id: 'dashboard', title: 'Dashboard', icon: 'chart', body: function () {
        return '<p>The ' + go('#/dashboard', 'Dashboard') + ' is the accountability view, mainly for leads and exec.</p>' +
          '<ul class="help-list"><li><b>Team cards</b> show open, overdue, blocked and stale counts. A team is ' + App.healthPill('off') + ' with several overdue tasks, blocked work that is also late, or an off-track check-in; ' + App.healthPill('risk') + ' if anything is overdue, blocked, stale or at risk; otherwise ' + App.healthPill('on') + '.</li>' +
          '<li><b>Needs attention</b> lists every task that is overdue, blocked, off track, waiting on help, unowned, or has no check-in in ' + C.STALE_DAYS + '+ days, with a <b>Nudge</b> or <b>Take it</b> button.</li>' +
          '<li><b>Open help requests</b> are listed oldest first, so nobody waits forever.</li>' +
          '<li><b>Workload</b> shows how many open, overdue and due-soon tasks each person owns, and when they last checked in.</li></ul>' +
          '<p>Suggested routine: leads go through “Needs attention” at their weekly team meeting, and exec skims the Dashboard before the board meeting.</p>';
      }
    },
    {
      id: 'docs', title: 'Docs & checklists', icon: 'docs', body: function () {
        return '<ul class="help-list"><li><b>Shared docs</b>: pin the links people keep asking for (handbooks, budget sheet, brand kit, curriculum), by team.</li>' +
          '<li><b>Files in tasks</b>: every doc and link attached to any task, newest first. Handy for “where was that flyer?”.</li>' +
          '<li><b>Checklists</b>: reusable step lists for things you do repeatedly (speaker event, marketing campaign, cohort launch…). <b>Start a task from this</b> creates a task with the steps, and step dates are counted back from the task’s due date. Anyone can create one; write <code>(-7)</code> at the end of a step to make it due 7 days before the task.</li></ul>' +
          '<p>Go to ' + go('#/docs', 'Docs & checklists') + '.</p>';
      }
    },
    {
      id: 'people', title: 'People & roles', icon: 'people', body: function () {
        return '<p>' + go('#/people', 'People') + ' shows everyone by team, with how many open and overdue tasks they own. Click a person to see their tasks.</p>' +
          table([
            ['Edit tasks', 'all teams', 'their team(s)', 'their team(s), plus tasks they own, created or collaborate on'],
            ['Delete tasks', 'any', 'their team’s', 'ones they created'],
            ['Projects', 'any', 'their team’s', 'create in their team'],
            ['People', 'add/edit anyone, set roles', 'add/edit members of their team', 'edit own profile']
          ], ['', 'Exec', 'Team lead', 'Member']) +
          '<p class="muted">Everyone can see everything, comment, ask for help and nudge. Anyone can tick off a step assigned to them on any task.</p>';
      }
    },
    {
      id: 'claude', title: 'Using Claude', icon: 'send', body: function () {
        var I = App.S.integrations || {};
        return '<p>If Claude is connected to the tracker, you can ask it to add or change tasks in plain language. For example:</p>' +
          '<ul class="help-list"><li>“Add an events task to book Ida Noyes for the Jan 21 talk, owned by Grace, due Jan 6.”</li><li>“Mark the tracking-link task as done.”</li><li>“Make Jackie the owner of the Feb 10 research post and add a step to draft slides by Feb 6.”</li><li>“Post a check-in on the RSO fair post: at risk, date still TBD.”</li></ul>' +
          '<p><b>How:</b> use any Claude (claude.ai, the Claude apps, or Claude Code) with <b>Google Drive</b> connected under your UChicago account, and tell it to use the “AI Safety Tracker - Claude inbox” folder and read <code>tracker-snapshot.json</code> in it. Changes are made <b>as you, with your permissions</b>, show up within about a minute, and don’t send Slack messages unless you ask.</p>' +
          '<p>' + (I.claude ? 'Claude is connected. ' + (I.claude.folderUrl ? '<a href="' + esc(App.safeUrl(I.claude.folderUrl)) + '" target="_blank" rel="noopener">Open the Claude inbox folder</a>. Share it as Editor with anyone who should be able to use Claude with the tracker.' : 'Ask an exec member to share the Claude inbox folder with you.') : 'An exec member needs to turn this on first (see “Running the tracker” below).') + '</p>';
      }
    },
    {
      id: 'shortcuts', title: 'Keyboard shortcuts', icon: 'zap', body: function () {
        return table([
          [k('N'), 'New task'], [k('/') + ' or ' + k('⌘K'), 'Search tasks, people, teams and pages, or run a command'],
          [k('G') + ' then ' + k('H'), 'My work'], [k('G') + ' then ' + k('I'), 'Inbox'], [k('G') + ' then ' + k('D'), 'Dashboard'], [k('G') + ' then ' + k('A'), 'All tasks'],
          [k('G') + ' then ' + k('P'), 'People'], [k('G') + ' then ' + k('C'), 'Docs & checklists'], [k('Esc'), 'Close the task panel or a dialog'],
          [k('⌘/Ctrl') + ' + ' + k('Enter'), 'Send a comment or check-in'], [k('?'), 'Show shortcuts']
        ]);
      }
    },
    {
      id: 'faq', title: 'FAQ & troubleshooting', icon: 'help', body: function () {
        var qa = [
          ['I can’t edit a task.', 'It belongs to another team. You can still comment, ask for help, or tick steps assigned to you. Ask that team’s lead to add you as a collaborator if you need to edit it.'],
          ['I’m not getting Slack DMs.', 'The tracker finds you in Slack by your UChicago email. If your Slack uses another email, open Settings → Edit profile and paste your Slack member ID (Slack → your profile → ⋯ → Copy member ID).'],
          ['It says I’m not on the roster.', 'Click your name if it’s listed, or add yourself. Exec and team leads can fix your role and teams in Settings → People.'],
          ['I see “Sorry, unable to open the file” or the wrong account.', 'Google gets confused when you’re signed into several accounts. Open the tracker in an incognito window or a browser profile signed into only your UChicago account.'],
          ['Someone else’s change isn’t showing.', 'Changes from others appear within about 20 seconds, or as soon as you click back into the tab. Reload if needed.'],
          ['Where do task files live?', 'In the shared “AI Safety Tracker files” Google Drive folder, organized by team and task. Use “New Google file” in a task to create them in the right place.'],
          ['I found a bug or have an idea.', 'Click <b>Feedback</b> in the bottom-right corner of any page. It goes straight to the people maintaining the tracker.'],
          ['Who do I ask for help with the tracker itself?', 'Any exec member, or send it through the Feedback button.']
        ];
        return qa.map(function (x) { return '<details class="help-qa"><summary>' + x[0] + '</summary><p>' + x[1] + '</p></details>'; }).join('');
      }
    },
    {
      id: 'admin', title: 'Running the tracker (exec & leads)', icon: 'settings', admin: true, body: function () {
        return '<ul class="help-list">' +
          '<li><b>Invite people:</b> everyone on the roster just needs the link. Use <b>Copy invite message</b> in ' + go('#/settings', 'Settings → People') + ' for a ready-made Slack post.</li>' +
          '<li><b>Roster:</b> Settings → People → <b>Import roster</b> (one line per person: <code>Name, email, role, teams, title</code>) or <b>Add person</b>. Only exec can make someone a lead or exec.</li>' +
          '<li><b>Teams:</b> Settings → Teams → Edit to set each team’s description, <b>Slack channel ID</b> and <b>Drive folder</b>.</li>' +
          '<li><b>Slack:</b> one-time setup in the Apps Script project (a bot token in Script properties), then channel IDs per team. Settings → Integrations → <b>Send a test message</b> checks it.</li>' +
          '<li><b>Tasks from Slack:</b> in Settings → Teams → Edit, turn on <b>Let people add tasks from this channel</b> and <code>/invite @Tracker</code> in that channel. Add <code>ANTHROPIC_API_KEY</code> in Script properties so Claude writes the drafts and reads replies. Shared channels that aren’t one team’s (e.g. #general) can be added under Settings → Integrations → Other channels, each with a default team. Set a shared “done” channel there too.</li>' +
          '<li><b>Claude:</b> run <code>setupClaudeBridge</code> once in the Apps Script editor, then share the Claude inbox folder with people who should be able to use it.</li>' +
          '<li><b>Feedback:</b> reports from the Feedback button appear in Settings → Feedback and are emailed to the maintainers.</li>' +
          '<li><b>Data:</b> everything is stored in the “AI Safety Tracker data” Google Sheet; Settings → Export downloads a full copy.</li>' +
          '<li>Full setup details are in <code>tracker/README.md</code> in the website repository.</li></ul>';
      }
    }
  ];
  App.HELP_SECTIONS = SECTIONS;

  var PAGE_HELP = { home: 'my-work', inbox: 'inbox', dashboard: 'dashboard', all: 'task-views', team: 'task-views', project: 'task-views', person: 'task-views', docs: 'docs', people: 'people', settings: 'admin', help: 'start' };
  App.helpSectionFor = function (path) { return PAGE_HELP[path] || 'start'; };

  /* ---------- the page ---------- */
  App.views.help = function () {
    var q = (App.S.ui.helpQ || '').toLowerCase();
    var me = App.me() || {};
    var sections = SECTIONS.filter(function (s) { return !s.admin || me.role !== 'member'; });
    var rendered = sections.map(function (s) { return { s: s, html: s.body() }; });
    if (q) rendered = rendered.filter(function (r) { return (r.s.title + ' ' + r.html.replace(/<[^>]+>/g, ' ')).toLowerCase().indexOf(q) !== -1; });
    var html = '<div class="wrap help-layout">' +
      '<nav class="help-toc" aria-label="Help sections"><input class="input" placeholder="Search the guide…" data-fk="help-q" data-input="helpQ" value="' + esc(App.S.ui.helpQ || '') + '" style="margin-bottom:10px;padding:6px 10px;font-size:13px">' +
      sections.map(function (s) { return '<a href="#/help?s=' + s.id + '" class="help-toc-link' + (App.S.route.query.s === s.id ? ' on' : '') + '">' + icon(s.icon, 14) + '<span>' + esc(s.title) + '</span></a>'; }).join('') +
      '<div class="hint" style="margin-top:14px;padding:0 6px">Still stuck? Use the <b>Feedback</b> button, bottom right.</div></nav>' +
      '<div class="help-body">' +
      (rendered.length ? rendered.map(function (r) { return '<section class="card help-sec" id="help-' + r.s.id + '"><h2>' + icon(r.s.icon, 18) + esc(r.s.title) + (r.s.admin ? ' <span class="chip">exec & leads</span>' : '') + '</h2>' + r.html + '</section>'; }).join('') : '<div class="card empty"><b>Nothing in the guide matches “' + esc(q) + '”.</b><div>Try another word, or send your question with the Feedback button.</div></div>') +
      '</div></div>';
    return { title: 'Help & guide', sub: 'How the tracker works, in five minutes', content: html };
  };
  A.helpQ = (function () {
    var t = null;
    return function (el) { clearTimeout(t); t = setTimeout(function () { App.S.ui.helpQ = el.value; App.render(); }, 150); };
  })();
  A.pageHelp = function () { App.go('#/help?s=' + App.helpSectionFor(App.S.route.path)); };

  /* ---------- getting started card (My work) ---------- */
  App.gettingStartedCard = function () {
    var me = App.me();
    if (!me || App.prefs.get('gs:dismissed:' + me.id, '')) return '';
    var st = App.S.state;
    var myTasks = C.activeTasks(st);
    var postedUpdate = myTasks.some(function (t) { return (t.feed || []).some(function (e) { return e.by === me.id && (e.kind === 'checkin' || e.kind === 'comment'); }); });
    var created = myTasks.some(function (t) { return t.createdBy === me.id; });
    var steps = [
      { done: !!App.prefs.get('seen:settings', ''), html: 'Check your profile in ' + go('#/settings', 'Settings') },
      { done: !!App.prefs.get('seen:team', ''), html: 'Open your team’s page' + (me.teams[0] ? ' (' + go('#/team/' + esc(me.teams[0]), esc((C.team(st, me.teams[0]) || {}).name || 'team')) + ')' : '') },
      { done: postedUpdate, html: 'Post a check-in or comment on a task' },
      { done: created, html: 'Add a task with quick add (try <code>… due fri</code>)' },
      { done: !!App.prefs.get('seen:help', ''), html: 'Skim the ' + go('#/help', 'Help & guide') }
    ];
    var n = steps.filter(function (s) { return s.done; }).length;
    if (n === steps.length) return '';
    return '<div class="card card-pad gs-card"><h3>' + icon('star', 15) + 'Getting started <span class="muted" style="font-weight:400">· ' + n + ' of ' + steps.length + '</span><span style="flex:1"></span><button type="button" class="icon-btn" data-act="dismissGettingStarted" title="Hide" aria-label="Hide getting started">' + icon('x', 14) + '</button></h3>' +
      '<div class="progress" style="margin:-2px 0 10px"><span style="width:' + Math.round(100 * n / steps.length) + '%"></span></div>' +
      steps.map(function (s) { return '<div class="gs-step' + (s.done ? ' done' : '') + '"><span class="check sq' + (s.done ? ' on' : '') + '">' + icon('check', 11) + '</span><span>' + s.html + '</span></div>'; }).join('') + '</div>';
  };
  A.dismissGettingStarted = function () { App.prefs.set('gs:dismissed:' + App.S.meId, '1'); App.render(); };

  /* ---------- invite message ---------- */
  App.inviteMessage = function () {
    var url = App.S.mode === 'live' && App.S.appUrl ? App.S.appUrl : location.href.split('#')[0];
    return 'Hi everyone! We’re moving our team tasks into one tracker: ' + url + '\n\n' +
      'Sign in with your UChicago Google account. You’re already on the roster.\n\n' +
      'Three habits:\n' +
      '1. Every task has one owner and a due date.\n' +
      '2. Post a quick check-in on your tasks each week (on track / at risk / off track).\n' +
      '3. Stuck? Click “Ask for help” in the task. It pings the person on Slack.\n\n' +
      'Start on “My work”, and see “Help & guide” in the sidebar for a 5-minute tour. Questions or bugs: reply here or use the Feedback button in the tracker.';
  };
  A.copyInvite = function () {
    var msg = App.inviteMessage();
    App.modal({
      title: 'Invite message', body: '<p class="hint" style="margin:0 0 8px">Post this in Slack (or email it). Everyone on the roster just needs the link.</p><textarea class="textarea" id="inv-text" style="min-height:220px">' + esc(msg) + '</textarea>',
      foot: '<button type="button" class="btn" data-close>Close</button><button type="button" class="btn primary" id="inv-copy">' + icon('copy', 14) + 'Copy</button>',
      onMount: function (el) {
        el.querySelector('#inv-copy').onclick = function () { App.copyText(el.querySelector('#inv-text').value); App.toast('Copied. Paste it in Slack.'); };
      }
    });
  };
})(App);
