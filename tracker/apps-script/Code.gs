/* ==========================================================================
   AI Safety @ UChicago team tracker: Google Apps Script backend.

   - Serves the app (Index.html) as a web app restricted to your Google
     Workspace domain, so everyone signs in with their UChicago account.
   - Stores data in a Google Sheet (one tab per collection, one row per item).
   - Runs every change through TrackerCore.applyOp (Core.gs), the same code the
     browser runs, so permissions are enforced on the server.
   - Sends Slack notifications and creates Google Drive files and folders.

   Setup: see tracker/README.md. In short: run setup() once from the editor,
   then Deploy -> New deployment -> Web app (Execute as: Me, Access: UChicago).

   Script properties (Project Settings -> Script properties):
     SPREADSHEET_ID     created by setup()
     DRIVE_FOLDER_ID    created by setup(), or set it to a folder in a Shared Drive
     ALLOWED_DOMAIN     default "uchicago.edu"; only these emails can use the app
     JOIN_MODE          "open" (default): anyone in the domain can add themselves as a member
                        "closed": only people an exec/lead has added (by email) can get in
     SLACK_BOT_TOKEN    xoxb-... token of your Slack app (recommended: DMs + channels)
     SLACK_WEBHOOK_URL  alternative: one incoming webhook (everything goes to one channel)
     SLACK_WINS_CHANNEL channel ID for "task completed" posts (set in Settings); default: team channel
     UPDATE_BRANCH      branch "Update tracker" pulls from (default "main"); UPDATE_REPO defaults to
                        "uchicago-xlab/website". DEPLOYED_SHA / DEPLOYED_AT are set by the update.
     SLACK_DAILY_DMS    "on" to send each person an 8am DM of their tasks (off by default; set in Settings)
     SLACK_REPORTS_CHANNEL daily team check + weekly summary: empty = team channels, "off", or one
                        channel ID (set in Settings)
     SLACK_EXTRA_CHANNELS  shared channels (not one team's) where people can add tasks; set in Settings
     QUIET_HOURS        optional: hold Slack DMs during these Chicago hours, e.g. "22-8" (off by default)
     ANTHROPIC_API_KEY  lets the Slack bot use Claude to write task drafts and read thread replies
     CLAUDE_MODEL       optional model override for the Slack bot (default claude-opus-5-5)
     DIGEST_HOUR        hour (0-23, Chicago time) for the daily digest; default 8
     APP_URL            the web app's /exec link (Deploy -> Manage deployments). Set it: Google
                        often reports the editor-only /dev link, which breaks links for others.
     CLAUDE_FOLDER_ID   created by setupClaudeBridge(): the Drive folder Claude writes requests to
     FEEDBACK_EMAIL     who gets Feedback-button submissions (comma-separated); setup()
                        sets it to the deploying account
     FEEDBACK_SLACK_CHANNEL  optional channel ID to post feedback to (bot token mode)
     GITHUB_TOKEN       optional fine-grained token with Issues: read & write on GITHUB_REPO
     GITHUB_REPO        e.g. "uchicago-xlab/website": bugs/ideas also become GitHub issues
                        labelled "tracker-feedback" (public repo = public issues; names are left out)
   ========================================================================== */

var PROPS = PropertiesService.getScriptProperties();
var COLLECTIONS = ['teams', 'people', 'projects', 'tasks', 'templates', 'resources'];
// Readable columns written next to the JSON so the sheet is useful to humans too.
var SUMMARY = {
  tasks: ['title', 'team', 'status', 'owner', 'dueDate'],
  people: ['name', 'email', 'role', 'teams'],
  teams: ['name'],
  projects: ['name', 'team', 'dueDate'],
  templates: ['name', 'team'],
  resources: ['title', 'url', 'team']
};
var MAX_CELL = 49000; // Google Sheets allows 50,000 characters per cell

/* ======================= web app ======================= */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('AI Safety Tracker')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** First call from the browser: who is this, and everything they can see. */
function bootstrap() {
  var email = currentEmail_();
  var state = readAll_();
  var me = TrackerCore.personByEmail(state, email);
  var base = { email: email, appUrl: appUrl_(), serverTime: serverTime_(), integrations: integrations_(me) };
  if (!me) {
    // Not on the roster: show only what the join screen needs.
    base.state = TrackerCore.emptyState();
    base.state.teams = state.teams.filter(function (t) { return !t.deleted; });
    if (joinMode_() === 'open') {
      base.state.people = state.people.filter(function (p) { return !p.deleted && !p.email && p.role === 'member'; })
        .map(function (p) { return { id: p.id, name: p.name, title: p.title, role: p.role, teams: p.teams }; });
    } else {
      return { error: 'You (' + email + ') are not on the tracker roster yet. Ask an exec member or your team lead to add your email.' };
    }
    return base;
  }
  base.state = state;
  return base;
}

/** Everything changed since `since` (an ISO time from a previous serverTime). */
function getChanges(since) {
  var email = currentEmail_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var time = serverTime_();
    var out = {};
    COLLECTIONS.forEach(function (coll) {
      var sh = sheet_(coll);
      var n = sh.getLastRow();
      out[coll] = [];
      if (n < 2) return;
      var width = headers_(coll).length;
      var vals = sh.getRange(2, 1, n - 1, width).getValues();
      vals.forEach(function (row) {
        if (since && String(row[1]) <= since) return;
        var item = parse_(row[width - 1]);
        if (item) out[coll].push(item);
      });
    });
    var me = TrackerCore.personByEmail({ people: readCollection_('people') }, email);
    if (!me) return { error: 'You are no longer on the roster. Reload the page.' };
    return { entities: out, serverTime: time, integrations: integrations_(me) };
  } finally {
    lock.releaseLock();
  }
}

/** Applies a batch of changes from the browser. */
function applyOps(ops) {
  var email = currentEmail_();
  if (!Array.isArray(ops)) return { error: 'Bad request.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var state, results = [], events = [], entities = {}, removed = [];
  try {
    state = readAll_();
    var me = TrackerCore.personByEmail(state, email);
    if (!me) return { error: 'You are not on the roster yet. Reload the page to join.' };
    var changed = {};
    ops.slice(0, 50).forEach(function (op) {
      if (!op || op.type === 'join') { results.push({ ok: false, error: 'Not allowed.' }); return; }
      var r = TrackerCore.applyOp(state, op, me.id);
      results.push({ ok: r.ok, error: r.error || null });
      if (r.ok) {
        r.changed.forEach(function (c) { (changed[c.coll] = changed[c.coll] || {})[c.id] = true; });
        events = events.concat(r.events);
      } else {
        // send back the server's copy so the browser drops its optimistic version
        var tgt = opTarget_(op);
        if (tgt) {
          var cur = TrackerCore.byId(state[tgt.coll] || [], tgt.id);
          if (cur) (changed[tgt.coll] = changed[tgt.coll] || {})[tgt.id] = 'send';
          else removed.push(tgt);
        }
      }
    });
    Object.keys(changed).forEach(function (coll) {
      var all = Object.keys(changed[coll]).map(function (id) { return TrackerCore.byId(state[coll], id); }).filter(Boolean);
      var toWrite = all.filter(function (item) { return changed[coll][item.id] === true; });
      if (toWrite.length) writeItems_(coll, toWrite);
      entities[coll] = all;
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  try { notify_(state, events); } catch (e) { console.error('Slack notify failed: ' + e); }
  return { results: results, entities: entities, removed: removed, serverTime: serverTime_() };
}

/** A signed-in person who isn't on the roster adds themselves (or claims a member entry). */
function join(payload) {
  var email = currentEmail_();
  if (joinMode_() !== 'open') return { error: 'Self sign-up is turned off. Ask an exec member or your team lead to add ' + email + '.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var state = readAll_();
    if (!TrackerCore.personByEmail(state, email)) {
      var op = { type: 'join', email: email };
      if (payload && payload.claimId) op.claimId = String(payload.claimId);
      else op.person = { name: payload && payload.person && payload.person.name, title: payload && payload.person && payload.person.title, teams: (payload && payload.person && payload.person.teams || []).filter(function (t) { return t !== 'exec'; }) };
      var r = TrackerCore.applyOp(state, op, null);
      if (!r.ok) return { error: r.error };
      writeItems_('people', r.changed.map(function (c) { return TrackerCore.byId(state.people, c.id); }));
      SpreadsheetApp.flush();
    }
    return { state: state };
  } finally {
    lock.releaseLock();
  }
}

/* ======================= Google Drive ======================= */

/** Creates a Doc/Sheet/Slides/Form or a folder inside the task's Drive folder and attaches it. */
function driveCreate(taskId, kind, title) {
  var email = currentEmail_();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var state = readAll_();
    var me = TrackerCore.personByEmail(state, email);
    if (!me) return { error: 'You are not on the roster.' };
    var task = TrackerCore.task(state, taskId);
    if (!task || task.deleted) return { error: 'Task not found.' };
    var hadFolder = !!task.driveFolderId;
    var folder = taskFolder_(state, task);
    var name = String(title || task.title).slice(0, 120);
    var url, linkTitle;
    if (kind === 'folder') {
      url = folder.getUrl();
      linkTitle = 'Drive folder';
    } else {
      var file;
      if (kind === 'doc') { var d = DocumentApp.create(name); url = d.getUrl(); file = DriveApp.getFileById(d.getId()); linkTitle = name; }
      else if (kind === 'sheet') { var s = SpreadsheetApp.create(name); url = s.getUrl(); file = DriveApp.getFileById(s.getId()); linkTitle = name; }
      else if (kind === 'slides') { var p = SlidesApp.create(name); url = p.getUrl(); file = DriveApp.getFileById(p.getId()); linkTitle = name; }
      else if (kind === 'form') { var f = FormApp.create(name); url = f.getEditUrl(); file = DriveApp.getFileById(f.getId()); linkTitle = name + ' (form)'; }
      else return { error: 'Unknown file type.' };
      file.moveTo(folder);
    }
    var ops = [];
    if (kind !== 'folder' && !hadFolder) ops.push({ type: 'addLink', taskId: task.id, link: { url: folder.getUrl(), title: 'Drive folder', kind: 'folder', driveFolder: folder.getId() } });
    ops.push({ type: 'addLink', taskId: task.id, link: { url: url, title: linkTitle, driveFolder: folder.getId() } });
    for (var i = 0; i < ops.length; i++) {
      var r = TrackerCore.applyOp(state, ops[i], me.id);
      if (!r.ok) return { error: r.error };
    }
    writeItems_('tasks', [task]);
    SpreadsheetApp.flush();
    return { entities: { tasks: [task] }, url: url };
  } finally {
    lock.releaseLock();
  }
}

/** Name and type of a Drive file, used to title pasted links. Returns {} if the deployer can't see it. */
function driveFileInfo(url) {
  currentEmail_();
  var m = String(url || '').match(/[-\w]{25,}/);
  if (!m) return {};
  try { var f = DriveApp.getFileById(m[0]); return { name: f.getName(), mimeType: f.getMimeType() }; } catch (e) { /* not a file or no access */ }
  try { var d = DriveApp.getFolderById(m[0]); return { name: d.getName(), mimeType: 'folder' }; } catch (e) { /* no access */ }
  return {};
}

function driveRoot_() {
  var id = PROPS.getProperty('DRIVE_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { console.warn('DRIVE_FOLDER_ID not accessible, creating a new folder'); } }
  var folder = DriveApp.createFolder('AI Safety Tracker files');
  PROPS.setProperty('DRIVE_FOLDER_ID', folder.getId());
  shareWithDomain_(folder);
  return folder;
}
function teamFolder_(state, teamId) {
  var team = TrackerCore.team(state, teamId);
  if (team && team.driveFolderUrl) {
    var m = String(team.driveFolderUrl).match(/folders\/([-\w]{20,})/);
    if (m) { try { return DriveApp.getFolderById(m[1]); } catch (e) { console.warn('Team folder for ' + team.name + ' not accessible: ' + e); } }
  }
  var root = driveRoot_();
  var name = team ? team.name : 'Other';
  var it = root.getFoldersByName(name);
  return it.hasNext() ? it.next() : root.createFolder(name);
}
function taskFolder_(state, task) {
  if (task.driveFolderId) { try { return DriveApp.getFolderById(task.driveFolderId); } catch (e) { /* recreate below */ } }
  var folder = teamFolder_(state, task.team).createFolder(String(task.title).slice(0, 100));
  task.driveFolderId = folder.getId();
  return folder;
}
function shareWithDomain_(folder) {
  try { folder.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.EDIT); }
  catch (e) { console.warn('Could not share the tracker folder with the domain (an admin policy may block it). Share it manually. ' + e); }
}

/* ======================= Slack ======================= */

function slackCfg_() {
  var token = PROPS.getProperty('SLACK_BOT_TOKEN');
  var webhook = PROPS.getProperty('SLACK_WEBHOOK_URL');
  if (token) return { token: token };
  if (webhook) return { webhook: webhook };
  return null;
}
function slackEscape_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function taskLink_(taskId) { return appUrl_() + (taskId ? '?task=' + encodeURIComponent(taskId) : ''); }

function notify_(state, events) {
  var cfg = slackCfg_();
  if (!cfg || !events || !events.length) return;
  if (cfg.token) { slackEnqueue_(state, events); return; } // batched, quiet-hours aware: see Slack.gs
  events.forEach(function (ev) {
    var d = TrackerCore.describeEvent(state, ev);
    if (!d) return;
    var text = slackEscape_(d.text) + '  <' + taskLink_(ev.taskId) + '|Open task →>';
    if (cfg.token) {
      d.dm.forEach(function (pid) { var p = TrackerCore.person(state, pid); if (p) slackDM_(p, text); });
      if (d.channel) {
        var team = TrackerCore.team(state, d.channel);
        if (team && team.slackChannel) slackApi_('chat.postMessage', { channel: team.slackChannel, text: text, unfurl_links: false });
      }
    } else {
      var names = d.dm.map(function (pid) { var p = TrackerCore.person(state, pid); return p ? p.name : null; }).filter(Boolean);
      if (!names.length && !d.channel) return;
      slackWebhook_((names.length ? '*For ' + slackEscape_(names.join(', ')) + ':* ' : '') + text);
    }
  });
}

function slackApi_(method, payload) {
  var token = PROPS.getProperty('SLACK_BOT_TOKEN');
  if (!token) return null;
  var res = UrlFetchApp.fetch('https://slack.com/api/' + method, {
    method: 'post', contentType: 'application/json; charset=utf-8', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token }, payload: JSON.stringify(payload)
  });
  var body = {};
  try { body = JSON.parse(res.getContentText()); } catch (e) { body = { ok: false, error: 'bad response' }; }
  if (!body.ok) console.warn('Slack ' + method + ' failed: ' + body.error);
  return body;
}
function slackApiGet_(method, params) {
  var token = PROPS.getProperty('SLACK_BOT_TOKEN');
  var qs = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  var res = UrlFetchApp.fetch('https://slack.com/api/' + method + '?' + qs, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
  try { return JSON.parse(res.getContentText()); } catch (e) { return { ok: false }; }
}
function slackUserId_(p) {
  if (p.slackId) return p.slackId;
  if (!p.email) return null;
  var cache = CacheService.getScriptCache();
  var key = 'slack:' + p.email;
  var hit = cache.get(key);
  if (hit) return hit === '-' ? null : hit;
  var r = slackApiGet_('users.lookupByEmail', { email: p.email });
  var id = r && r.ok && r.user ? r.user.id : null;
  cache.put(key, id || '-', id ? 21600 : 3600);
  return id;
}
function slackDM_(p, text) {
  var id = slackUserId_(p);
  if (!id) { console.warn('No Slack user found for ' + p.name + ' (' + p.email + ')'); return false; }
  var r = slackApi_('chat.postMessage', { channel: id, text: text, unfurl_links: false });
  return !!(r && r.ok);
}
function slackWebhook_(text) {
  var url = PROPS.getProperty('SLACK_WEBHOOK_URL');
  if (!url) return;
  UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify({ text: text }) });
}

/** "Send a test message" button in Settings. */
function slackTest() {
  var email = currentEmail_();
  var cfg = slackCfg_();
  if (!cfg) return { error: 'Slack is not configured. Add SLACK_BOT_TOKEN (or SLACK_WEBHOOK_URL) in Script properties.' };
  var state = readAll_();
  var me = TrackerCore.personByEmail(state, email);
  var text = '👋 Test from the AI Safety tracker. Notifications are working. <' + appUrl_() + '|Open the tracker>';
  if (cfg.token) {
    if (!me) return { error: 'You are not on the roster.' };
    return slackDM_(me, text) ? { message: 'Sent you a Slack DM.' } : { error: 'Slack couldn’t find you by ' + email + '. Add your Slack member ID to your profile, and check the bot has the users:read.email and chat:write scopes.' };
  }
  slackWebhook_(text);
  return { message: 'Posted a test message to the webhook channel.' };
}

/* ======================= feedback button ======================= */

var FEEDBACK_HEADERS = ['id', 'at', 'status', 'type', 'from', 'email', 'page', 'task', 'message', 'details', 'issue'];
var FEEDBACK_TYPES = { bug: 'Bug', idea: 'Idea', confusing: 'Confusing', praise: 'Praise' };

function feedbackSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName('feedback');
  if (!sh) {
    sh = ss.insertSheet('feedback');
    sh.getRange(1, 1, 1, FEEDBACK_HEADERS.length).setValues([FEEDBACK_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(1, 1, sh.getMaxRows(), FEEDBACK_HEADERS.length).setNumberFormat('@');
  }
  return sh;
}

/** Called by the Feedback button. Logs to the sheet and tells the maintainers. */
function submitFeedback(fb) {
  var email = currentEmail_();
  fb = fb || {};
  var type = FEEDBACK_TYPES[fb.type] ? fb.type : 'idea';
  var message = String(fb.message || '').trim().slice(0, 5000);
  if (message.length < 3) return { error: 'Please write a little more.' };
  // light spam guard: 10 submissions per person per hour
  var cache = CacheService.getScriptCache();
  var key = 'fb:' + email;
  var count = parseInt(cache.get(key) || '0', 10);
  if (count >= 10) return { error: 'That’s a lot of feedback in one hour! Please try again a bit later.' };
  cache.put(key, String(count + 1), 3600);

  var me = TrackerCore.personByEmail({ people: readCollection_('people') }, email);
  var name = me ? me.name : email;
  var ctx = fb.context && typeof fb.context === 'object' ? fb.context : {};
  var id = 'fb_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  var at = new Date().toISOString();
  var task = ctx.task && ctx.task.title ? String(ctx.task.title).slice(0, 200) : '';
  var details = JSON.stringify(ctx).slice(0, 8000);

  var issueUrl = '';
  if (type !== 'praise') {
    try { issueUrl = createGithubIssue_(type, message, ctx); } catch (e) { console.warn('GitHub issue failed: ' + e); }
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = feedbackSheet_();
    var row = [id, at, 'open', type, cellText_(name), email, cellText_(ctx.pageName || ctx.page || ''), cellText_(task), (/^[=+\-@]/.test(message) ? "'" + message : message), details, issueUrl];
    sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setNumberFormat('@').setValues([row]);
  } finally {
    lock.releaseLock();
  }
  try { notifyFeedback_({ type: type, name: name, email: email, message: message, page: ctx.pageName || ctx.page || '', task: task, errors: ctx.errors || [], issueUrl: issueUrl, details: details }); }
  catch (e) { console.warn('Feedback notification failed: ' + e); }
  return { ok: true, id: id, issueUrl: issueUrl };
}

function notifyFeedback_(f) {
  var label = FEEDBACK_TYPES[f.type];
  var to = String(PROPS.getProperty('FEEDBACK_EMAIL') || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  var summary = label + ' from ' + f.name + (f.page ? ' on "' + f.page + '"' : '');
  if (to.length) {
    MailApp.sendEmail({
      to: to.join(','), replyTo: f.email, name: 'AI Safety Tracker',
      subject: '[Tracker feedback] ' + label + ': ' + TrackerCore.clip(f.message, 70),
      body: summary + (f.task ? '\nTask: ' + f.task : '') + '\n\n' + f.message +
        (f.errors.length ? '\n\nRecent errors:\n' + f.errors.map(function (e) { return '- ' + e.msg; }).join('\n') : '') +
        (f.issueUrl ? '\n\nGitHub issue: ' + f.issueUrl : '') +
        '\n\nReply to this email to answer ' + f.name + ' directly.\nAll feedback: Settings → Feedback in the tracker (' + appUrl_() + ')\n\nTechnical details: ' + f.details
    });
  }
  var text = (f.type === 'bug' ? '🐞' : f.type === 'praise' ? '❤️' : f.type === 'confusing' ? '😕' : '💡') + ' *Tracker feedback* · ' + slackEscape_(summary) + '\n>' + slackEscape_(TrackerCore.clip(f.message, 600)).replace(/\n/g, '\n>') +
    (f.errors.length ? '\n_' + f.errors.length + ' recent error(s) attached_' : '') + (f.issueUrl ? '\n<' + f.issueUrl + '|GitHub issue>' : '');
  var cfg = slackCfg_();
  if (!cfg) return;
  if (cfg.token) {
    var channel = PROPS.getProperty('FEEDBACK_SLACK_CHANNEL');
    if (channel) slackApi_('chat.postMessage', { channel: channel, text: text, unfurl_links: false });
    else to.forEach(function (addr) { slackDM_({ name: addr, email: addr }, text); });
  } else {
    slackWebhook_(text);
  }
}

/** Files bugs and ideas as GitHub issues when GITHUB_TOKEN and GITHUB_REPO are set. Leaves out names and task titles. */
function createGithubIssue_(type, message, ctx) {
  var token = PROPS.getProperty('GITHUB_TOKEN');
  var repo = PROPS.getProperty('GITHUB_REPO');
  if (!token || !repo) return '';
  // keep @handles and code fences in user text from pinging people or breaking the layout
  var safe = function (s) { return String(s || '').replace(/@/g, '@\u200b').replace(/~~~/g, '~ ~ ~'); };
  var title = '[Tracker ' + FEEDBACK_TYPES[type].toLowerCase() + '] ' + TrackerCore.clip(safe(message), 80);
  var tech = { page: ctx.page || '', version: ctx.version || '', mode: ctx.mode || '', role: ctx.role || '', browser: ctx.browser || '', screen: ctx.screen || '', errors: (ctx.errors || []).map(function (e) { return e.msg; }) };
  var body = '**Type:** ' + FEEDBACK_TYPES[type] + '\n**Page:** `' + safe(tech.page).replace(/`/g, '') + '`\n\n~~~text\n' + safe(message) + '\n~~~\n\n<details><summary>Technical details</summary>\n\n~~~json\n' + safe(JSON.stringify(tech, null, 2)) + '\n~~~\n</details>\n\n_Sent with the Feedback button in the team tracker (tracker/). Who sent it and which task they were on are in the tracker’s private feedback log._';
  var labels = ['tracker-feedback', type === 'bug' ? 'bug' : 'enhancement'];
  function post(withLabels) {
    var payload = { title: title, body: body };
    if (withLabels) payload.labels = labels;
    return UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/issues', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(payload),
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'ai-safety-tracker' }
    });
  }
  var res = post(true);
  if (res.getResponseCode() === 422) res = post(false); // e.g. labels not allowed
  if (res.getResponseCode() >= 300) { console.warn('GitHub ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300)); return ''; }
  return JSON.parse(res.getContentText()).html_url || '';
}

/** Feedback inbox for exec (Settings → Feedback). */
function listFeedback() {
  requireExec_();
  var sh = feedbackSheet_();
  var n = sh.getLastRow();
  if (n < 2) return { items: [] };
  var rows = sh.getRange(2, 1, n - 1, FEEDBACK_HEADERS.length).getValues();
  var items = rows.map(function (r) {
    var o = {};
    FEEDBACK_HEADERS.forEach(function (h, i) { o[h] = String(r[i]); });
    o.details = parse_(o.details) || {};
    o.pageName = o.page;
    return o;
  }).filter(function (o) { return o.id; });
  items.reverse();
  return { items: items.slice(0, 300) };
}
function setFeedbackStatus(id, status) {
  requireExec_();
  if (['open', 'done'].indexOf(status) === -1) return { error: 'Bad status.' };
  var sh = feedbackSheet_();
  var n = sh.getLastRow();
  if (n < 2) return { error: 'Not found.' };
  var ids = sh.getRange(2, 1, n - 1, 1).getValues().map(function (r) { return String(r[0]); });
  var idx = ids.indexOf(String(id));
  if (idx === -1) return { error: 'Not found.' };
  sh.getRange(idx + 2, 3).setValues([[status]]);
  return { ok: true };
}
function requireExec_(what) {
  var me = TrackerCore.personByEmail({ people: readCollection_('people') }, currentEmail_());
  if (!me || me.role !== 'exec') throw new Error('Only exec members can ' + (what || 'see the feedback log') + '.');
  return me;
}

/* ======================= digests (time-driven triggers) ======================= */

function dailyDigest() {
  var cfg = slackCfg_();
  if (!cfg) return;
  var state = readAll_();
  var today = TrackerCore.todayKey();
  function line(t) {
    var owner = TrackerCore.person(state, t.owner);
    return '• <' + taskLink_(t.id) + '|' + slackEscape_(t.title) + '>' + (t.dueDate ? ' (due ' + t.dueDate + ')' : '') + (owner ? ' · ' + slackEscape_(owner.name) : '');
  }
  if (cfg.token && PROPS.getProperty('SLACK_DAILY_DMS') === 'on') { // personal 8am DMs: off unless an exec turns them on
    TrackerCore.activePeople(state).forEach(function (p) {
      if (p.slackNotify === 'off') return;
      var d = TrackerCore.personDigest(state, p.id, today);
      var parts = [];
      if (d.overdue.length) parts.push('*Overdue*\n' + d.overdue.map(line).join('\n'));
      if (d.today.length) parts.push('*Due today*\n' + d.today.map(line).join('\n'));
      if (d.soon.length) parts.push('*Due in the next 3 days*\n' + d.soon.map(line).join('\n'));
      if (d.helpForMe.length) parts.push('*People waiting on your help*\n' + d.helpForMe.map(line).join('\n'));
      if (d.stale.length) parts.push('*Needs a check-in from you* (no update in ' + TrackerCore.STALE_DAYS + '+ days)\n' + d.stale.map(line).join('\n'));
      if (parts.length) slackDM_(p, '☀️ Good morning ' + slackEscape_(p.name.split(' ')[0]) + '! Here’s your tracker update.\n\n' + parts.join('\n\n') + '\n\n<' + appUrl_() + '|Open My work>');
    });
  }
  var reports = reportsChannel_();
  if (reports === 'off') return;
  var combined = [];
  state.teams.filter(function (t) { return !t.deleted; }).forEach(function (team) {
    var d = TrackerCore.teamDigest(state, team.id, today);
    var parts = [];
    if (d.overdue.length) parts.push('*Overdue (' + d.overdue.length + ')*\n' + d.overdue.map(line).join('\n'));
    if (d.blocked.length) parts.push('*Blocked (' + d.blocked.length + ')*\n' + d.blocked.map(line).join('\n'));
    if (d.help.length) parts.push('*Waiting on help (' + d.help.length + ')*\n' + d.help.map(line).join('\n'));
    if (d.unowned.length) parts.push('*No owner yet (' + d.unowned.length + ')*\n' + d.unowned.map(line).join('\n'));
    if (d.stale.length) parts.push('*No check-in in ' + TrackerCore.STALE_DAYS + '+ days (' + d.stale.length + ')*\n' + d.stale.map(line).join('\n'));
    if (!parts.length) return;
    if (reports) { combined.push('*' + slackEscape_(team.name) + '*\n' + parts.join('\n')); return; }
    var text = '📋 *' + slackEscape_(team.name) + ' daily check*\n\n' + parts.join('\n\n');
    if (cfg.token && team.slackChannel) slackApi_('chat.postMessage', { channel: team.slackChannel, text: text, unfurl_links: false });
    else if (cfg.webhook) slackWebhook_(text);
  });
  if (reports && combined.length) {
    var all = '📋 *Daily check*\n\n' + combined.join('\n\n');
    if (cfg.token) slackApi_('chat.postMessage', { channel: reports, text: all, unfurl_links: false });
    else slackWebhook_(all);
  }
}
// Where the daily team check and the weekly summary go: '' = each team's channel (weekly: exec's),
// 'off' = not posted, or one channel ID for all of them. Set in Settings -> Integrations.
function reportsChannel_() { return (PROPS.getProperty('SLACK_REPORTS_CHANNEL') || '').trim(); }

function weeklySummary() {
  var cfg = slackCfg_();
  if (!cfg) return;
  var reports = reportsChannel_();
  if (reports === 'off') return;
  var state = readAll_();
  var rows = state.teams.filter(function (t) { return !t.deleted; }).map(function (team) {
    var d = TrackerCore.teamDigest(state, team.id);
    return '*' + slackEscape_(team.name) + '*: ' + d.doneThisWeek.length + ' done last week · ' + d.open.length + ' open · ' + d.overdue.length + ' overdue · ' + d.blocked.length + ' blocked · ' + d.stale.length + ' need a check-in';
  });
  var text = '🗓️ *Weekly tracker summary*\n' + rows.join('\n') + '\n<' + appUrl_() + '|Open the dashboard>';
  var exec = TrackerCore.team(state, 'exec');
  if (cfg.token && reports) slackApi_('chat.postMessage', { channel: reports, text: text, unfurl_links: false });
  else if (cfg.token && exec && exec.slackChannel) slackApi_('chat.postMessage', { channel: exec.slackChannel, text: text, unfurl_links: false });
  else if (cfg.webhook) slackWebhook_(text);
}

/* ======================= Claude bridge (through Google Drive) =======================
   Lets Claude (or any assistant using a person's own Google Drive) read and change the
   tracker with no API keys:
     - Claude writes a JSON file named "<anything>.request.json" into the Claude inbox folder.
     - Every minute, processClaudeInbox() picks it up. The person who owns that file (Google
       says who created it) is who the changes are made as, with the same permission rules
       as the app. Only people on the roster can do anything.
     - It writes "<anything>.result.json" back, and keeps "tracker-snapshot.json" current:
       teams, people, projects, checklists and open tasks, plus instructions for Claude.
   Run setupClaudeBridge() once from the editor to create the folder and the trigger. */

var CLAUDE_INSTRUCTIONS = [
  'This folder connects Claude to the AI Safety @ UChicago team tracker.',
  'To change the tracker, create a plain-text file in this folder whose name ends in ".request.json" (e.g. "2027-01-03-marketing.request.json"). Within about a minute it is processed as the person who created the file, and "<same name>.result.json" appears with the outcome (task ids and links). Read it to confirm.',
  'Body: {"notify": false, "requests": [ ... ]}. notify=false (default) sends no Slack messages; people still see new tasks in the tracker.',
  'Actions: createTask {title, team, owner, collaborators[], due, start, priority, status, project, checklist, notes, steps:[{text, owner, due}], links:[{url, title}]} | updateTask {task, set:{title, owner, collaborators, due, start, priority, status, team, project, notes}} | addSteps {task, steps[]} | completeStep {task, step} | comment {task, text} | checkin {task, health: on|risk|off, text} | requestHelp {task, to, message} | addLink {task, url, title} | createProject {name, team, start, due, description} | createChecklist {name, team, description, steps:[{text, offsetDays}]} (offsetDays = days before (-) or after the task due date) | deleteTask {task}.',
  'People: email (best) or full name. Teams: id or name. Projects and checklists: name (a missing project is created). Dates: YYYY-MM-DD. priority: low|med|high|urgent. status: todo|doing|blocked|review|done. task: a task id from this snapshot, or its exact title.',
  'A checklist adds its steps, dated from the task due date. createTask refuses a title that already exists on that team unless "allowDuplicate": true.',
  'Use this snapshot for names, ids and what already exists. It is refreshed within a minute of any change.'
].join('\n');

/** Run once from the editor: creates the private Claude inbox folder, a first snapshot, and the 1-minute trigger. */
function setupClaudeBridge() {
  var folder = claudeFolder_();
  if (!folder) {
    folder = DriveApp.createFolder('AI Safety Tracker - Claude inbox');
    PROPS.setProperty('CLAUDE_FOLDER_ID', folder.getId());
  }
  writeSnapshot_(readAll_(), PROPS.getProperty('DATA_VERSION') || '0');
  installTriggers();
  console.log('Claude inbox: ' + folder.getUrl() + '\nIt is private to you. To let someone else add tasks through their own Claude, share this folder with them as Editor.');
}

function claudeFolder_() {
  var id = PROPS.getProperty('CLAUDE_FOLDER_ID');
  if (!id) return null;
  try { var f = DriveApp.getFolderById(id); return f.isTrashed() ? null : f; } catch (e) { return null; }
}

/** Time-driven (every minute). Cheap when there is nothing to do. */
function processClaudeInbox() {
  var folder = claudeFolder_();
  if (!folder) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  var state = null, events = [];
  try {
    var it = folder.searchFiles("title contains '.request' and trashed = false");
    var files = [];
    while (it.hasNext()) { var f = it.next(); if (/\.request(\.json|\.txt)?$/i.test(f.getName())) files.push(f); }
    if (files.length) {
      var done = JSON.parse(PROPS.getProperty('CLAUDE_PROCESSED') || '[]');
      files.sort(function (a, b) { return a.getDateCreated() - b.getDateCreated(); });
      files.slice(0, 20).forEach(function (f) {
        if (done.indexOf(f.getId()) !== -1) return;
        state = state || readAll_();
        var out;
        try { out = handleClaudeRequest_(state, f); }
        catch (e) { out = { result: { file: f.getName(), ok: false, error: String(e && e.message || e) }, events: [] }; }
        events = events.concat(out.events || []);
        var base = f.getName().replace(/\.request(\.json|\.txt)?$/i, '');
        folder.createFile(base + '.result.json', JSON.stringify(out.result, null, 2), MimeType.PLAIN_TEXT);
        done.push(f.getId());
        try { f.setName(base + '.processed.json'); } catch (e) { console.warn('Could not rename ' + f.getName() + ': ' + e); }
      });
      PROPS.setProperty('CLAUDE_PROCESSED', JSON.stringify(done.slice(-300)));
    }
    var ver = PROPS.getProperty('DATA_VERSION') || '0';
    if (ver !== PROPS.getProperty('SNAPSHOT_VERSION') || PROPS.getProperty('SNAPSHOT_DAY') !== TrackerCore.todayKey()) {
      writeSnapshot_(state || readAll_(), ver);
    }
  } finally {
    lock.releaseLock();
  }
  if (events.length) { try { notify_(state, events); } catch (e) { console.warn('Slack notify failed: ' + e); } }
}

function readRequestText_(f) {
  if (f.getMimeType() === MimeType.GOOGLE_DOCS) return DocumentApp.openById(f.getId()).getBody().getText();
  return f.getBlob().getDataAsString();
}

function handleClaudeRequest_(state, f) {
  var owner = f.getOwner();
  var email = owner ? String(owner.getEmail()).toLowerCase() : '';
  var result = { file: f.getName(), as: email, processedAt: new Date().toISOString(), ok: false, results: [] };
  var domain = (PROPS.getProperty('ALLOWED_DOMAIN') || 'uchicago.edu').toLowerCase();
  if (!email || email.slice(-domain.length - 1) !== '@' + domain) { result.error = 'Requests must come from an @' + domain + ' account (this file belongs to ' + (email || 'nobody') + ').'; return { result: result }; }
  var me = TrackerCore.personByEmail(state, email);
  if (!me) { result.error = email + ' is not on the tracker roster.'; return { result: result }; }
  var text = readRequestText_(f);
  if (text.length > 300000) { result.error = 'Request is too large (max 300 KB).'; return { result: result }; }
  var body;
  try { body = JSON.parse(text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')); }
  catch (e) { result.error = 'Not valid JSON: ' + e.message; return { result: result }; }
  var reqs = Array.isArray(body) ? body : body && body.requests;
  if (!Array.isArray(reqs)) { result.error = 'Expected {"requests": [...]}.'; return { result: result }; }
  var notify = !Array.isArray(body) && body.notify === true;
  var changed = {}, events = [];
  reqs.slice(0, 100).forEach(function (rq, i) {
    var r = runClaudeAction_(state, me, rq || {}, notify);
    var row = { index: i, action: rq && rq.action, ok: r.ok };
    ['error', 'taskId', 'title', 'url', 'projectId', 'createdProject', 'warnings'].forEach(function (k) { if (r[k] !== undefined && r[k] !== null) row[k] = r[k]; });
    result.results.push(row);
    r.changed.forEach(function (c) { (changed[c.coll] = changed[c.coll] || {})[c.id] = true; });
    events = events.concat(r.events);
  });
  Object.keys(changed).forEach(function (coll) {
    writeItems_(coll, Object.keys(changed[coll]).map(function (id) { return TrackerCore.byId(state[coll], id); }).filter(Boolean));
  });
  SpreadsheetApp.flush();
  if (reqs.length > 100) result.warning = 'Only the first 100 requests were processed.';
  result.ok = result.results.every(function (r) { return r.ok; });
  return { result: result, events: notify ? events : [] };
}

/* name resolution for requests */
function cl_norm_(v) { return String(v == null ? '' : v).trim().toLowerCase(); }
function cl_person_(state, v) {
  v = cl_norm_(v).replace(/^@/, '');
  if (!v) return null;
  var ppl = TrackerCore.activePeople(state);
  var hit = ppl.filter(function (p) { return p.id === v || (p.email && p.email.toLowerCase() === v) || p.name.toLowerCase() === v; })[0];
  if (hit) return hit;
  var first = ppl.filter(function (p) { return p.name.toLowerCase().split(' ')[0] === v; });
  if (first.length === 1) return first[0];
  var em = ppl.filter(function (p) { return p.email && p.email.split('@')[0].indexOf(v) === 0; });
  return em.length === 1 ? em[0] : null;
}
function cl_team_(state, v) {
  v = cl_norm_(v).replace(/^#/, '');
  if (!v) return null;
  var ts = state.teams.filter(function (t) { return !t.deleted; });
  return ts.filter(function (t) { return t.id === v || t.name.toLowerCase() === v; })[0] || null;
}
function cl_project_(state, v, teamId) {
  v = cl_norm_(v);
  if (!v) return null;
  var ps = state.projects.filter(function (p) { return !p.deleted && (p.id === v || p.name.toLowerCase() === v); });
  return ps.filter(function (p) { return !teamId || p.team === teamId; })[0] || (teamId ? null : ps[0]) || null;
}
function cl_checklist_(state, v) {
  v = cl_norm_(v);
  if (!v) return null;
  var ts = state.templates.filter(function (t) { return !t.deleted; });
  return ts.filter(function (t) { return t.id === v || t.name.toLowerCase() === v; })[0] ||
    ts.filter(function (t) { return t.name.toLowerCase().indexOf(v) === 0; })[0] || null;
}
function cl_task_(state, v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return { error: 'Missing "task".' };
  var t = TrackerCore.task(state, s);
  if (t && !t.deleted) return { task: t };
  var m = TrackerCore.activeTasks(state).filter(function (x) { return x.title.toLowerCase() === s.toLowerCase(); });
  if (m.length === 1) return { task: m[0] };
  return { error: m.length ? 'Several tasks are titled "' + s + '"; use the task id.' : 'No task "' + s + '".' };
}
function cl_date_(v, label) {
  if (v === null || v === '') return { value: null };
  if (v === undefined) return {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return { error: label + ' must be YYYY-MM-DD (got "' + v + '").' };
  return { value: String(v) };
}
var CL_STATUS = { todo: 'todo', 'not started': 'todo', doing: 'doing', 'in progress': 'doing', blocked: 'blocked', review: 'review', 'in review': 'review', done: 'done', complete: 'done', completed: 'done' };
var CL_PRIO = { low: 'low', med: 'med', medium: 'med', high: 'high', urgent: 'urgent' };

function runClaudeAction_(state, me, rq, notify) {
  var out = { ok: false, changed: [], events: [], warnings: [] };
  function fail(msg) { out.error = msg; if (!out.warnings.length) delete out.warnings; return out; }
  function apply(op) {
    var r = TrackerCore.applyOp(state, op, me.id);
    if (!r.ok) return r.error;
    out.changed = out.changed.concat(r.changed);
    out.events = out.events.concat(r.events);
    return null;
  }
  function people(list) {
    var ids = [];
    for (var i = 0; i < (list || []).length; i++) { var p = cl_person_(state, list[i]); if (!p) return { error: 'No one on the roster matches "' + list[i] + '".' }; ids.push(p.id); }
    return { ids: ids };
  }
  function buildSteps(list) {
    var steps = [];
    for (var i = 0; i < (list || []).length; i++) {
      var s = typeof list[i] === 'string' ? { text: list[i] } : (list[i] || {});
      if (!String(s.text || '').trim()) continue;
      var who = null;
      if (s.owner) { var p = cl_person_(state, s.owner); if (!p) return { error: 'No one on the roster matches step owner "' + s.owner + '".' }; who = p.id; }
      var d = cl_date_(s.due, 'Step due date');
      if (d.error) return { error: d.error };
      steps.push(TrackerCore.newStep(s.text, { assignee: who, due: d.value || null }));
    }
    return { steps: steps };
  }
  function projectFor(name, teamId) {
    if (name === null || name === '') return { id: null };
    var p = cl_project_(state, name, teamId);
    if (p) return { id: p.id, team: p.team };
    if (!teamId) return { error: 'Project "' + name + '" not found; give a team to create it.' };
    var tm = TrackerCore.team(state, teamId);
    var id = TrackerCore.uid('pr');
    var err = apply({ type: 'upsert', coll: 'projects', item: { id: id, name: String(name).trim(), team: teamId, color: tm ? tm.color : '#64748b', description: '' } });
    if (err) return { error: err };
    out.createdProject = String(name).trim();
    return { id: id, team: teamId };
  }
  var taskUrl = function (id) { return appUrl_() ? appUrl_() + '?task=' + encodeURIComponent(id) : ''; };

  switch (rq.action) {
    case 'createTask': {
      var title = String(rq.title || '').trim();
      if (!title) return fail('createTask needs a title.');
      var team = null;
      if (rq.team) { team = cl_team_(state, rq.team); if (!team) return fail('No team "' + rq.team + '". Teams: ' + state.teams.filter(function (t) { return !t.deleted; }).map(function (t) { return t.id; }).join(', ') + '.'); }
      var teamId = team ? team.id : null;
      var proj = { id: null };
      if (rq.project) {
        var existing = cl_project_(state, rq.project, teamId);
        if (existing) { proj = { id: existing.id, team: existing.team }; teamId = teamId || existing.team; }
        else if (!teamId) return fail('Project "' + rq.project + '" not found; give a team to create it.');
      }
      if (!teamId) return fail('createTask needs a team.');
      if (!rq.allowDuplicate && TrackerCore.activeTasks(state).some(function (t) { return t.team === teamId && t.title.toLowerCase() === title.toLowerCase(); })) {
        var dup = TrackerCore.activeTasks(state).filter(function (t) { return t.team === teamId && t.title.toLowerCase() === title.toLowerCase(); })[0];
        out.taskId = dup.id; out.url = taskUrl(dup.id);
        return fail('A task with this title already exists on that team (id ' + dup.id + '). Set "allowDuplicate": true to add another.');
      }
      var owner = null;
      if (rq.owner) { var op_ = cl_person_(state, rq.owner); if (!op_) return fail('No one on the roster matches owner "' + rq.owner + '".'); owner = op_.id; }
      var collab = people(rq.collaborators);
      if (collab.error) return fail(collab.error);
      var due = cl_date_(rq.due, 'due'); if (due.error) return fail(due.error);
      var start = cl_date_(rq.start, 'start'); if (start.error) return fail(start.error);
      var prio = rq.priority ? CL_PRIO[cl_norm_(rq.priority)] : 'med';
      if (!prio) return fail('priority must be low, med, high or urgent.');
      var status = rq.status ? CL_STATUS[cl_norm_(rq.status)] : 'todo';
      if (!status) return fail('status must be todo, doing, blocked, review or done.');
      var steps = [];
      if (rq.checklist) {
        var tpl = cl_checklist_(state, rq.checklist);
        if (!tpl) out.warnings.push('Checklist "' + rq.checklist + '" not found; no checklist steps added.');
        else (tpl.steps || []).forEach(function (s) { steps.push(TrackerCore.newStep(s.text, { due: due.value && typeof s.offsetDays === 'number' ? TrackerCore.addDays(due.value, s.offsetDays) : null })); });
      }
      var extra = buildSteps(rq.steps);
      if (extra.error) return fail(extra.error);
      steps = steps.concat(extra.steps);
      var links = [];
      (rq.links || []).forEach(function (l) {
        if (l && TrackerCore.isHttpUrl(l.url)) links.push({ id: TrackerCore.uid('l'), title: String(l.title || '').trim() || TrackerCore.titleFromUrl(l.url), url: String(l.url).trim(), kind: TrackerCore.linkKind(l.url), addedBy: me.id, at: TrackerCore.nowIso() });
        else out.warnings.push('Skipped a link that is not a full https:// URL.');
      });
      if (rq.project && !proj.id) { var np = projectFor(rq.project, teamId); if (np.error) return fail(np.error); proj = np; }
      var id = TrackerCore.uid('t');
      var err = apply({ type: 'createTask', silent: !notify, task: {
        id: id, title: title, team: teamId, project: proj.id, owner: owner, collaborators: collab.ids,
        dueDate: due.value || null, startDate: start.value || null, priority: prio, status: status,
        description: String(rq.notes || ''), steps: steps, links: links } });
      if (err) return fail(err);
      out.ok = true; out.taskId = id; out.title = title; out.url = taskUrl(id); out.projectId = proj.id || undefined;
      break;
    }
    case 'updateTask': {
      var ref = cl_task_(state, rq.task); if (ref.error) return fail(ref.error);
      var t = ref.task, set = rq.set || {}, patch = {};
      if ('title' in set) patch.title = String(set.title || '');
      if ('owner' in set) { if (!set.owner) patch.owner = null; else { var po = cl_person_(state, set.owner); if (!po) return fail('No one on the roster matches owner "' + set.owner + '".'); patch.owner = po.id; } }
      if ('collaborators' in set) { var cs = people(set.collaborators); if (cs.error) return fail(cs.error); patch.collaborators = cs.ids; }
      if ('due' in set) { var dd = cl_date_(set.due, 'due'); if (dd.error) return fail(dd.error); patch.dueDate = dd.value; }
      if ('start' in set) { var sd = cl_date_(set.start, 'start'); if (sd.error) return fail(sd.error); patch.startDate = sd.value; }
      if ('priority' in set) { if (!CL_PRIO[cl_norm_(set.priority)]) return fail('priority must be low, med, high or urgent.'); patch.priority = CL_PRIO[cl_norm_(set.priority)]; }
      if ('status' in set) { if (!CL_STATUS[cl_norm_(set.status)]) return fail('status must be todo, doing, blocked, review or done.'); patch.status = CL_STATUS[cl_norm_(set.status)]; }
      if ('team' in set) { var tt = cl_team_(state, set.team); if (!tt) return fail('No team "' + set.team + '".'); patch.team = tt.id; }
      if ('project' in set) { var pp = projectFor(set.project, patch.team || t.team); if (pp.error) return fail(pp.error); patch.project = pp.id; }
      if ('notes' in set) patch.description = String(set.notes || '');
      var e1 = apply({ type: 'updateTask', id: t.id, patch: patch }); if (e1) return fail(e1);
      out.ok = true; out.taskId = t.id; out.title = t.title; out.url = taskUrl(t.id);
      break;
    }
    case 'addSteps': {
      var r2 = cl_task_(state, rq.task); if (r2.error) return fail(r2.error);
      var bs = buildSteps(rq.steps); if (bs.error) return fail(bs.error);
      for (var i = 0; i < bs.steps.length; i++) { var e2 = apply({ type: 'addStep', taskId: r2.task.id, step: bs.steps[i] }); if (e2) return fail(e2); }
      out.ok = true; out.taskId = r2.task.id; out.title = r2.task.title; out.url = taskUrl(r2.task.id);
      break;
    }
    case 'completeStep': case 'uncompleteStep': {
      var r3 = cl_task_(state, rq.task); if (r3.error) return fail(r3.error);
      var want = cl_norm_(rq.step);
      var st = (r3.task.steps || []).filter(function (s) { return s.id === rq.step || s.text.toLowerCase() === want; })[0] ||
        (r3.task.steps || []).filter(function (s) { return want && s.text.toLowerCase().indexOf(want) === 0; })[0];
      if (!st) return fail('No step "' + rq.step + '" on that task.');
      var e3 = apply({ type: 'updateStep', taskId: r3.task.id, stepId: st.id, patch: { done: rq.action === 'completeStep' } }); if (e3) return fail(e3);
      out.ok = true; out.taskId = r3.task.id; out.title = r3.task.title; out.url = taskUrl(r3.task.id);
      break;
    }
    case 'comment': case 'checkin': case 'addLink': case 'requestHelp': case 'deleteTask': {
      var r4 = cl_task_(state, rq.task); if (r4.error) return fail(r4.error);
      var op;
      if (rq.action === 'comment') op = { type: 'addComment', taskId: r4.task.id, text: rq.text, id: TrackerCore.uid('f') };
      else if (rq.action === 'checkin') op = { type: 'checkin', taskId: r4.task.id, health: cl_norm_(rq.health), text: rq.text || '', id: TrackerCore.uid('f') };
      else if (rq.action === 'addLink') op = { type: 'addLink', taskId: r4.task.id, link: { id: TrackerCore.uid('l'), url: rq.url, title: rq.title || '' } };
      else if (rq.action === 'requestHelp') { var hp = cl_person_(state, rq.to); if (!hp) return fail('No one on the roster matches "' + rq.to + '".'); op = { type: 'requestHelp', taskId: r4.task.id, to: hp.id, message: rq.message || '', id: TrackerCore.uid('h') }; }
      else op = { type: 'deleteTask', id: r4.task.id };
      var e4 = apply(op); if (e4) return fail(e4);
      out.ok = true; out.taskId = r4.task.id; out.title = r4.task.title; out.url = taskUrl(r4.task.id);
      break;
    }
    case 'createProject': {
      var tp = cl_team_(state, rq.team); if (!tp) return fail('createProject needs a valid team.');
      var nm = String(rq.name || '').trim(); if (!nm) return fail('createProject needs a name.');
      var ex = cl_project_(state, nm, tp.id);
      var s1 = cl_date_(rq.start, 'start'); if (s1.error) return fail(s1.error);
      var d1 = cl_date_(rq.due, 'due'); if (d1.error) return fail(d1.error);
      var item = { id: ex ? ex.id : TrackerCore.uid('pr'), name: nm, team: tp.id };
      if (!ex) item.color = tp.color;
      if (s1.value !== undefined) item.startDate = s1.value;
      if (d1.value !== undefined) item.dueDate = d1.value;
      if (rq.description !== undefined) item.description = String(rq.description);
      var e5 = apply({ type: 'upsert', coll: 'projects', item: item }); if (e5) return fail(e5);
      out.ok = true; out.projectId = item.id; out.title = nm;
      if (ex) out.warnings.push('Project already existed; updated it.');
      break;
    }
    case 'createChecklist': {
      var cn = String(rq.name || '').trim(); if (!cn) return fail('createChecklist needs a name.');
      var ct = null;
      if (rq.team) { ct = cl_team_(state, rq.team); if (!ct) return fail('No team "' + rq.team + '".'); }
      var csteps = (rq.steps || []).map(function (x) {
        var o = typeof x === 'string' ? { text: x } : (x || {});
        var step = { text: String(o.text || '').trim() };
        if (typeof o.offsetDays === 'number') step.offsetDays = Math.round(o.offsetDays);
        return step;
      }).filter(function (x) { return x.text; });
      if (!csteps.length) return fail('createChecklist needs at least one step.');
      var ce = state.templates.filter(function (t) { return !t.deleted && t.name.toLowerCase() === cn.toLowerCase(); })[0];
      var citem = { id: ce ? ce.id : TrackerCore.uid('tpl'), name: cn, team: ct ? ct.id : null, description: String(rq.description || ''), steps: csteps, links: ce ? ce.links || [] : [] };
      var e6 = apply({ type: 'upsert', coll: 'templates', item: citem }); if (e6) return fail(e6);
      out.ok = true; out.title = cn;
      if (ce) out.warnings.push('Checklist already existed; replaced its steps.');
      break;
    }
    default:
      return fail('Unknown action "' + rq.action + '".');
  }
  if (!out.warnings.length) delete out.warnings;
  return out;
}

function buildSnapshot_(state) {
  var today = TrackerCore.todayKey();
  var monthAgo = new Date(Date.now() - 30 * 86400000).toISOString();
  var pname = function (id) { var p = TrackerCore.person(state, id); return p ? p.name : null; };
  var tasks = TrackerCore.activeTasks(state).filter(function (t) { return !TrackerCore.isDone(t) || (t.completedAt || '') >= monthAgo; });
  tasks.sort(function (a, b) { return a.team < b.team ? -1 : a.team > b.team ? 1 : TrackerCore.compareTasks(a, b); });
  return {
    generatedAt: new Date().toISOString(), today: today, appUrl: appUrl_(),
    instructions: CLAUDE_INSTRUCTIONS,
    teams: state.teams.filter(function (t) { return !t.deleted; }).map(function (t) { return { id: t.id, name: t.name, leads: TrackerCore.teamLeads(state, t.id).map(function (p) { return p.name; }) }; }),
    people: TrackerCore.activePeople(state).map(function (p) { return { name: p.name, email: p.email || null, role: p.role, teams: p.teams, title: p.title || '' }; }),
    projects: state.projects.filter(function (p) { return !p.deleted && !p.archived; }).map(function (p) { return { id: p.id, name: p.name, team: p.team, start: p.startDate || null, due: p.dueDate || null }; }),
    checklists: state.templates.filter(function (t) { return !t.deleted; }).map(function (t) { return { name: t.name, team: t.team || null, steps: (t.steps || []).length, description: t.description || '' }; }),
    tasks: tasks.map(function (t) {
      var prog = TrackerCore.stepProgress(t);
      var proj = TrackerCore.byId(state.projects, t.project);
      return { id: t.id, title: t.title, team: t.team, project: proj && !proj.deleted ? proj.name : null, owner: pname(t.owner), due: t.dueDate || null, start: t.startDate || null, status: t.status, priority: t.priority, health: t.health || null, steps: prog.total ? prog.done + '/' + prog.total : null, overdue: TrackerCore.isOverdue(t, today), openHelp: TrackerCore.openHelp(t).length };
    })
  };
}
function writeSnapshot_(state, version) {
  var folder = claudeFolder_();
  if (!folder) return;
  var json = JSON.stringify(buildSnapshot_(state), null, 1);
  var file = null, id = PROPS.getProperty('CLAUDE_SNAPSHOT_ID');
  if (id) { try { file = DriveApp.getFileById(id); if (file.isTrashed()) file = null; } catch (e) { file = null; } }
  if (file) file.setContent(json);
  else { file = folder.createFile('tracker-snapshot.json', json, MimeType.PLAIN_TEXT); PROPS.setProperty('CLAUDE_SNAPSHOT_ID', file.getId()); }
  PROPS.setProperty('SNAPSHOT_VERSION', String(version));
  PROPS.setProperty('SNAPSHOT_DAY', TrackerCore.todayKey());
}

/* ======================= setup (run from the editor) ======================= */

/**
 * Run once from the Apps Script editor (select "setup" and click Run).
 * Creates the data spreadsheet and Drive folder, seeds teams, checklists and
 * shared docs, adds you as exec, and installs the daily/weekly Slack triggers.
 */
function setup() {
  setup_(false);
}
/** Same as setup(), but also loads the sample people, projects and tasks from the demo. */
function setupWithSampleData() {
  setup_(true);
}
function setup_(withSamples) {
  var id = PROPS.getProperty('SPREADSHEET_ID');
  var ss;
  if (id) ss = SpreadsheetApp.openById(id);
  else {
    ss = SpreadsheetApp.create('AI Safety Tracker data');
    PROPS.setProperty('SPREADSHEET_ID', ss.getId());
  }
  COLLECTIONS.forEach(function (c) { sheet_(c); });
  var blank = ss.getSheetByName('Sheet1');
  if (blank && ss.getSheets().length > 1) ss.deleteSheet(blank);

  var state = readAll_();
  var seed = withSamples ? TrackerSeed.demo() : TrackerSeed.roster();
  var email = Session.getEffectiveUser().getEmail().toLowerCase();
  ['teams', 'templates', 'resources'].concat(withSamples ? ['people', 'projects', 'tasks'] : []).forEach(function (coll) {
    if (state[coll].length) return; // never overwrite existing data
    writeItems_(coll, seed[coll]);
  });
  state = readAll_();
  if (!TrackerCore.personByEmail(state, email)) {
    var now = TrackerCore.nowIso();
    writeItems_('people', [{ id: TrackerCore.uid('p'), name: email.split('@')[0], email: email, role: 'exec', teams: ['exec'], title: 'Exec', slackId: '', createdAt: now, updatedAt: now }]);
  }
  var root = driveRoot_();
  if (!PROPS.getProperty('ALLOWED_DOMAIN')) PROPS.setProperty('ALLOWED_DOMAIN', email.split('@')[1] || 'uchicago.edu');
  if (!PROPS.getProperty('JOIN_MODE')) PROPS.setProperty('JOIN_MODE', 'open');
  if (!PROPS.getProperty('FEEDBACK_EMAIL')) PROPS.setProperty('FEEDBACK_EMAIL', email);
  feedbackSheet_();
  installTriggers();
  console.log('Done.\nData spreadsheet: ' + ss.getUrl() + '\nDrive folder: ' + root.getUrl() +
    '\nYou are on the roster as exec (' + email + '). Edit your name in the app (Settings -> Edit profile).' +
    '\nNext: Deploy -> New deployment -> Web app (Execute as: Me, Who has access: anyone in your domain).');
}

/** (Re)installs the daily digest and Monday summary triggers. */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['dailyDigest', 'weeklySummary', 'processClaudeInbox', 'slackWorker'].indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('slackWorker').timeBased().everyMinutes(1).create(); // exits at once when Slack isn't set up
  if (PROPS.getProperty('CLAUDE_FOLDER_ID')) ScriptApp.newTrigger('processClaudeInbox').timeBased().everyMinutes(1).create();
  var hour = parseInt(PROPS.getProperty('DIGEST_HOUR') || '8', 10);
  ScriptApp.newTrigger('dailyDigest').timeBased().everyDays(1).atHour(hour).inTimezone('America/Chicago').create();
  ScriptApp.newTrigger('weeklySummary').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(9).inTimezone('America/Chicago').create();
}

/* ======================= self-update from GitHub =======================
   Replaces this project's code with the latest from GitHub and points the live deployment
   (the one in APP_URL) at it, so nobody has to paste files or redeploy by hand.
   One-time setup: turn on "Google Apps Script API" at https://script.google.com/home/usersettings
   and set APP_URL. Then run updateFromGitHub() here, or click "Update tracker" in
   Settings -> Integrations (exec only). */
var UPDATE_FILES = [
  { name: 'appsscript', path: 'appsscript.json', type: 'JSON', must: '"oauthScopes"' },
  { name: 'Code', path: 'Code.gs', type: 'SERVER_JS', must: 'function doGet' },
  { name: 'Core', path: 'Core.gs', type: 'SERVER_JS', must: 'TrackerCore' },
  { name: 'Seed', path: 'Seed.gs', type: 'SERVER_JS', must: 'TrackerSeed' },
  { name: 'Slack', path: 'Slack.gs', type: 'SERVER_JS', must: 'function slackWorker' },
  { name: 'Index', path: 'Index.html', type: 'HTML', must: '<html' }
];
function updateFromGitHub() {
  var r = runUpdate_();
  if (r.error) throw new Error(r.error);
  console.log(r.message);
  return r.message;
}
/** From the app: exec only. */
function updateTracker() {
  requireExec_('update the tracker');
  return runUpdate_();
}
function updateInfo_() {
  return { sha: PROPS.getProperty('DEPLOYED_SHA') || '', at: PROPS.getProperty('DEPLOYED_AT') || '', branch: updateBranch_() };
}
function updateBranch_() { return (PROPS.getProperty('UPDATE_BRANCH') || 'main').trim(); }
function runUpdate_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { error: 'An update is already running. Try again in a minute.' };
  try {
    var repo = (PROPS.getProperty('UPDATE_REPO') || 'uchicago-xlab/website').trim();
    var branch = updateBranch_();
    var depId = (/\/s\/([A-Za-z0-9_-]+)\/exec/.exec(appUrl_()) || [])[1];
    if (!depId) return { error: 'Set the APP_URL script property to the tracker’s /exec link first (Deploy → Manage deployments → copy the web app URL).' };
    // Pin to one commit so all files match. GitHub's API often rate-limits Google's shared
    // servers, so if it says no, download from the branch and name the version by its contents.
    var ghHeaders = { Accept: 'application/vnd.github+json' };
    if (PROPS.getProperty('GITHUB_TOKEN')) ghHeaders.Authorization = 'Bearer ' + PROPS.getProperty('GITHUB_TOKEN');
    var ref = branch, sha = '', note = '';
    try {
      var c = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/commits/' + encodeURIComponent(branch), { headers: ghHeaders, muteHttpExceptions: true });
      if (c.getResponseCode() === 200) {
        var commit = JSON.parse(c.getContentText());
        sha = commit.sha; ref = sha;
        note = (commit.commit && commit.commit.message || '').split('\n')[0].slice(0, 80);
      }
    } catch (e) { /* fall back to the branch */ }
    var files = [];
    for (var i = 0; i < UPDATE_FILES.length; i++) {
      var f = UPDATE_FILES[i];
      var url = 'https://raw.githubusercontent.com/' + repo + '/' + ref + '/tracker/apps-script/' + f.path + (sha ? '' : '?t=' + Date.now());
      var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      var src = res.getContentText();
      if (res.getResponseCode() !== 200 || src.indexOf(f.must) === -1) return { error: 'Couldn’t download ' + f.path + ' from GitHub (' + res.getResponseCode() + '), so nothing was changed. Try again in a few minutes.' };
      files.push({ name: f.name, type: f.type, source: src });
    }
    if (!sha) {
      var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1, files.map(function (x) { return x.source; }).join('\u0000'), Utilities.Charset.UTF_8);
      sha = 'c' + digest.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
      note = 'latest on ' + branch;
    }
    if (sha === PROPS.getProperty('DEPLOYED_SHA')) return { ok: true, upToDate: true, message: 'Already up to date (' + sha.slice(0, 7) + ').', info: updateInfo_() };
    var scriptId = ScriptApp.getScriptId();
    var api = function (method, path, body) {
      var resp = UrlFetchApp.fetch('https://script.googleapis.com/v1/projects/' + scriptId + path, {
        method: method, contentType: 'application/json', payload: body ? JSON.stringify(body) : null,
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
      });
      var out = JSON.parse(resp.getContentText() || '{}');
      if (resp.getResponseCode() >= 300) {
        var msg = (out.error && out.error.message) || ('HTTP ' + resp.getResponseCode());
        // Two different switches: the person's (script.google.com/home/usersettings) and the
        // Google Cloud project's. Hidden default projects can't turn theirs on; see README.
        if (/User has not enabled/i.test(msg)) msg = 'Turn on “Google Apps Script API” at https://script.google.com/home/usersettings, then try again.';
        else if (/has not been used in project|SERVICE_DISABLED|is disabled/i.test(msg)) msg = 'This script’s Google Cloud project doesn’t have the Apps Script API turned on. Link the script to your own Cloud project with the API enabled (tracker/README.md → “Updating the live tracker”). Google said: ' + msg;
        throw new Error(msg);
      }
      return out;
    };
    var short = sha.slice(0, 7);
    try {
      api('put', '/content', { files: files });
      var v = api('post', '/versions', { description: 'GitHub ' + short + ': ' + note });
      api('put', '/deployments/' + depId, { deploymentConfig: { scriptId: scriptId, versionNumber: v.versionNumber, manifestFileName: 'appsscript', description: 'GitHub ' + short } });
    } catch (e) {
      return { error: 'Update failed: ' + e.message };
    }
    PROPS.setProperty('DEPLOYED_SHA', sha);
    PROPS.setProperty('DEPLOYED_AT', new Date().toISOString());
    return { ok: true, message: 'Updated to ' + short + ' (' + note + '). Reload the page to use it. If the Apps Script editor is open, reload it too before editing.', info: updateInfo_() };
  } finally {
    lock.releaseLock();
  }
}

/* ======================= storage ======================= */

function ss_() {
  var id = PROPS.getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('The tracker is not set up yet. An exec member needs to run setup() in the Apps Script editor.');
  return SpreadsheetApp.openById(id);
}
function headers_(coll) { return ['id', 'updatedAt', 'deleted'].concat(SUMMARY[coll] || []).concat(['json']); }
var sheetCache_ = {};
function sheet_(coll) {
  if (sheetCache_[coll]) return sheetCache_[coll];
  var ss = ss_();
  var sh = ss.getSheetByName(coll);
  if (!sh) {
    sh = ss.insertSheet(coll);
    var h = headers_(coll);
    sh.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold');
    sh.setFrozenRows(1);
    // plain text everywhere so dates and ISO times are never auto-converted
    sh.getRange(1, 1, sh.getMaxRows(), h.length).setNumberFormat('@');
    sh.setColumnWidth(h.length, 400);
  }
  sheetCache_[coll] = sh;
  return sh;
}
function parse_(json) {
  if (!json) return null;
  try { return JSON.parse(json); } catch (e) { return null; }
}
function readCollection_(coll) {
  var sh = sheet_(coll);
  var n = sh.getLastRow();
  if (n < 2) return [];
  var width = headers_(coll).length;
  return sh.getRange(2, width, n - 1, 1).getValues().map(function (r) { return parse_(r[0]); }).filter(Boolean);
}
function readAll_() {
  var state = TrackerCore.emptyState();
  COLLECTIONS.forEach(function (coll) { state[coll] = readCollection_(coll); });
  return state;
}
function cellText_(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) v = v.join(', ');
  v = String(v).slice(0, 500);
  // never let user text be interpreted as a formula
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}
function rowFor_(coll, item) {
  var json = JSON.stringify(item);
  if (json.length > MAX_CELL && coll === 'tasks') {
    var copy = JSON.parse(json);
    while (JSON.stringify(copy).length > MAX_CELL && copy.feed && copy.feed.length > 10) copy.feed.splice(0, Math.ceil(copy.feed.length / 5));
    json = JSON.stringify(copy);
  }
  if (json.length > MAX_CELL) throw new Error('This item is too large to save (over 50,000 characters). Move long notes into a linked Google Doc.');
  var row = [item.id, item.updatedAt || '', item.deleted ? 'TRUE' : ''];
  (SUMMARY[coll] || []).forEach(function (k) { row.push(cellText_(item[k])); });
  row.push(json);
  return row;
}
function writeItems_(coll, items) {
  if (!items || !items.length) return;
  PROPS.setProperty('DATA_VERSION', String(Date.now())); // tells the Claude snapshot to refresh
  var sh = sheet_(coll);
  var width = headers_(coll).length;
  var n = sh.getLastRow();
  var ids = n > 1 ? sh.getRange(2, 1, n - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  var appends = [];
  items.forEach(function (item) {
    var row = rowFor_(coll, item);
    var idx = ids.indexOf(item.id);
    if (idx === -1) { appends.push(row); ids.push(item.id); }
    else sh.getRange(idx + 2, 1, 1, width).setValues([row]);
  });
  if (appends.length) {
    var start = sh.getLastRow() + 1;
    sh.getRange(start, 1, appends.length, width).setNumberFormat('@').setValues(appends);
  }
}

/* ======================= helpers ======================= */

function currentEmail_() {
  var email = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!email) throw new Error('Google didn’t share your email with the tracker. Sign in with your UChicago Google account.');
  var domain = (PROPS.getProperty('ALLOWED_DOMAIN') || 'uchicago.edu').toLowerCase();
  if (email.slice(-domain.length - 1) !== '@' + domain) throw new Error('The tracker is only open to @' + domain + ' accounts. You are signed in as ' + email + '.');
  return email;
}
function joinMode_() { return (PROPS.getProperty('JOIN_MODE') || 'open').toLowerCase(); }
// Google often reports the editor-only /dev link here, so set APP_URL to the /exec link from
// Deploy -> Manage deployments; links in Slack, results and "Copy link" then work for everyone.
// A link without "/a/<domain>/" opens as whichever Google account is signed in first (often a
// personal Gmail), which shows "Sorry, unable to open the file at this time". Pin it to the domain.
function appUrl_() {
  var url = (PROPS.getProperty('APP_URL') || '').trim();
  if (!url) { try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { url = ''; } }
  var domain = (PROPS.getProperty('ALLOWED_DOMAIN') || 'uchicago.edu').toLowerCase();
  if (domain && /^https:\/\/script\.google\.com\/macros\//.test(url)) url = url.replace('https://script.google.com/macros/', 'https://script.google.com/a/macros/' + domain + '/');
  return url;
}
// a little behind real time, so a poll never skips a write that landed while it was reading
function serverTime_() { return new Date(Date.now() - 30000).toISOString(); }
function integrations_(me) {
  var cfg = slackCfg_();
  var out = { slack: cfg ? (cfg.token ? 'bot' : 'webhook') : '', drive: true, driveRootUrl: '', sheetUrl: '' };
  out.slackInfo = { wins: PROPS.getProperty('SLACK_WINS_CHANNEL') || '', claude: !!PROPS.getProperty('ANTHROPIC_API_KEY'), quietHours: PROPS.getProperty('QUIET_HOURS') || '', extraChannels: slackExtraChannels_(), reports: reportsChannel_(), dailyDms: PROPS.getProperty('SLACK_DAILY_DMS') === 'on' };
  out.update = updateInfo_();
  out.feedback = { email: !!PROPS.getProperty('FEEDBACK_EMAIL'), slack: !!cfg, github: !!(PROPS.getProperty('GITHUB_TOKEN') && PROPS.getProperty('GITHUB_REPO')) };
  var folderId = PROPS.getProperty('DRIVE_FOLDER_ID');
  if (folderId) out.driveRootUrl = 'https://drive.google.com/drive/folders/' + folderId;
  var claudeId = PROPS.getProperty('CLAUDE_FOLDER_ID');
  out.claude = claudeId ? { folderUrl: me && me.role === 'exec' ? 'https://drive.google.com/drive/folders/' + claudeId : '' } : null;
  if (me && me.role === 'exec') out.sheetUrl = 'https://docs.google.com/spreadsheets/d/' + PROPS.getProperty('SPREADSHEET_ID') + '/edit';
  return out;
}
function opTarget_(op) {
  if (!op) return null;
  if (op.type === 'createTask') return op.task && op.task.id ? { coll: 'tasks', id: op.task.id } : null;
  if (op.type === 'updateTask' || op.type === 'deleteTask' || op.type === 'restoreTask') return { coll: 'tasks', id: op.id };
  if (op.taskId) return { coll: 'tasks', id: op.taskId };
  if ((op.type === 'upsert') && op.item && op.item.id) return { coll: op.coll, id: op.item.id };
  if (op.type === 'remove') return { coll: op.coll, id: op.id };
  return null;
}
