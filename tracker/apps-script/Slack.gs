/* ==========================================================================
   Slack, part 2: a calmer outbox, and turning Slack messages into tasks.

   Outbox (instead of sending every notification the moment it happens):
     - DMs wait ~2 minutes and are combined per person, so five assignments
       become one message. Optional quiet hours (QUIET_HOURS, e.g. "22-8"
       Chicago time) hold DMs until morning; off unless set.
     - Each person picks a level in their profile: all, important (assigned,
       step assigned, help, @mention, nudge), digest only, or off.
     - Channel posts about the same task go in one thread per task.
     - "Completed" posts go to the wins channel (SLACK_WINS_CHANNEL) if set,
       otherwise the team channel, ~2 minutes after completion so a
       completion note added right after can be included.

   Capture, in channels whose team has "watch this channel" on:
     - Only when asked: someone reacts 📥 (inbox tray) to a message, writes a
       message that @mentions the bot, or replies in a message's thread with
       an @mention of the bot. The bot then drafts a task in that thread.
     - With ANTHROPIC_API_KEY set, Claude writes the draft and reads people's
       answers in the thread to fill in details; without it the message text
       becomes the title.
     - ✅ on the draft adds the task, created as the person who reacted (with
       their tracker permissions); ❌ removes the draft.

   slackWorker() runs every minute (installTriggers creates the trigger).
   ========================================================================== */

var SLACK_OUTBOX = 'slack_outbox';
var SLACK_PENDING = 'slack_pending';
var SLACK_THREADS = 'slack_threads';
var OUTBOX_HEAD = ['id', 'createdAt', 'sendAfter', 'kind', 'target', 'taskId', 'text', 'sentAt', 'meta'];
var PENDING_HEAD = ['id', 'createdAt', 'channel', 'msgTs', 'botTs', 'status', 'team', 'draft', 'lastSeenTs', 'requestedBy', 'taskId', 'label'];
var THREADS_HEAD = ['taskId', 'channel', 'ts'];
var IMPORTANT_EVENTS = ['assigned', 'stepAssigned', 'help', 'mention', 'nudge'];
var DM_BATCH_MS = 2 * 60 * 1000;
var DONE_DELAY_MS = 2 * 60 * 1000;
var MAX_NEW_MESSAGES_PER_RUN = 15;
var PENDING_TTL_MS = 3 * 86400000;

/* ---------- small sheet helpers (tabs next to the data tabs) ---------- */
function auxSheet_(name, head) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(1, 1, sh.getMaxRows(), head.length).setNumberFormat('@');
  }
  return sh;
}
function readRows_(sh, head) {
  var n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, head.length).getValues().map(function (r, i) {
    var o = { _row: i + 2 };
    head.forEach(function (h, j) { o[h] = r[j] === null || r[j] === undefined ? '' : String(r[j]); });
    return o;
  });
}
function safeCell_(v) {
  v = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}
function appendRows_(sh, head, objs) {
  if (!objs.length) return;
  var rows = objs.map(function (o) { return head.map(function (h) { return safeCell_(o[h]); }); });
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, head.length).setNumberFormat('@').setValues(rows);
}
function writeRow_(sh, head, o) {
  sh.getRange(o._row, 1, 1, head.length).setValues([head.map(function (h) { return safeCell_(o[h]); })]);
}

/* ---------- time ---------- */
function chicagoMinutes_(d) {
  var p = Utilities.formatDate(d, 'America/Chicago', 'H:mm').split(':');
  return +p[0] * 60 + +p[1];
}
/** If `now` is inside quiet hours, the time they end (ms); otherwise 0. */
function quietUntil_(now) {
  var q = String(PROPS.getProperty('QUIET_HOURS') || '').split('-');
  var start = (+q[0] || 0) * 60, end = (+q[1] || 0) * 60;
  if (start === end) return 0;
  var m = chicagoMinutes_(now);
  var inQuiet = start > end ? (m >= start || m < end) : (m >= start && m < end);
  if (!inQuiet) return 0;
  return now.getTime() + ((end - m + 1440) % 1440) * 60000;
}

/* ==========================================================================
   Outbox
   ========================================================================== */

/** Called by notify_() in bot-token mode: queues messages instead of sending them. */
function slackEnqueue_(state, events) {
  var now = new Date();
  var rows = [];
  var base = function (extra) {
    var o = { id: TrackerCore.uid('ob'), createdAt: now.toISOString(), sentAt: '', meta: '' };
    for (var k in extra) o[k] = extra[k];
    return o;
  };
  events.forEach(function (ev) {
    var d = TrackerCore.describeEvent(state, ev);
    if (!d) return;
    var link = '  <' + taskLink_(ev.taskId) + '|Open task →>';
    var text = slackEscape_(d.text) + link;
    d.dm.forEach(function (pid) {
      var p = TrackerCore.person(state, pid);
      if (!p) return;
      var level = p.slackNotify || 'all';
      if (level === 'off' || level === 'digest') return;
      if (level === 'important' && IMPORTANT_EVENTS.indexOf(ev.type) === -1) return;
      var after = Math.max(now.getTime() + DM_BATCH_MS, quietUntil_(now));
      rows.push(base({ sendAfter: new Date(after).toISOString(), kind: 'dm', target: pid, taskId: ev.taskId || '', text: text }));
    });
    if (ev.type === 'done') {
      var wins = PROPS.getProperty('SLACK_WINS_CHANNEL');
      var tm = TrackerCore.team(state, d.channel);
      var target = wins || (tm && tm.slackChannel);
      if (target) rows.push(base({ sendAfter: new Date(now.getTime() + DONE_DELAY_MS).toISOString(), kind: 'done', target: target, taskId: ev.taskId, text: '', meta: JSON.stringify({ by: ev.by, teamChannel: !wins }) }));
    } else if (d.channel) {
      var team = TrackerCore.team(state, d.channel);
      if (team && team.slackChannel) rows.push(base({ sendAfter: now.toISOString(), kind: 'channel', target: team.slackChannel, taskId: ev.taskId || '', text: text }));
    }
  });
  appendRows_(auxSheet_(SLACK_OUTBOX, OUTBOX_HEAD), OUTBOX_HEAD, rows);
}

function flushOutbox_() {
  var sh = auxSheet_(SLACK_OUTBOX, OUTBOX_HEAD);
  var rows = readRows_(sh, OUTBOX_HEAD);
  var now = Date.now();
  var due = rows.filter(function (r) { return !r.sentAt && Date.parse(r.sendAfter) <= now; });
  if (due.length) {
    var state = readAll_();
    var sentAt = new Date().toISOString();
    // DMs: one message per person
    var byPerson = {};
    due.filter(function (r) { return r.kind === 'dm'; }).forEach(function (r) { (byPerson[r.target] = byPerson[r.target] || []).push(r); });
    Object.keys(byPerson).forEach(function (pid) {
      var list = byPerson[pid];
      var p = TrackerCore.person(state, pid);
      if (p && p.slackNotify !== 'off' && p.slackNotify !== 'digest') {
        var text = list.length === 1 ? list[0].text : '*' + list.length + ' updates from the tracker*\n' + list.map(function (r) { return '• ' + r.text; }).join('\n');
        slackDM_(p, text);
      }
      list.forEach(function (r) { r.sentAt = sentAt; });
    });
    due.filter(function (r) { return r.kind === 'channel'; }).forEach(function (r) {
      postInTaskThread_(r.target, r.taskId, r.text);
      r.sentAt = sentAt;
    });
    due.filter(function (r) { return r.kind === 'done'; }).forEach(function (r) {
      var t = TrackerCore.task(state, r.taskId);
      if (t && !t.deleted && t.status === 'done') {
        var meta = parse_(r.meta) || {};
        var by = TrackerCore.person(state, meta.by);
        var tm = TrackerCore.team(state, t.team);
        var text = '✅ *' + slackEscape_(by ? by.name : 'Someone') + '* finished *' + slackEscape_(t.title) + '*' + (tm ? ' (' + slackEscape_(tm.name) + ')' : '') +
          (t.completionNote ? '\n>' + slackEscape_(TrackerCore.clip(t.completionNote, 500)) : '') + '  <' + taskLink_(t.id) + '|Open task →>';
        if (meta.teamChannel) postInTaskThread_(r.target, t.id, text);
        else slackApi_('chat.postMessage', { channel: r.target, text: text, unfurl_links: false });
      }
      r.sentAt = sentAt; // reopened before it went out: nothing to announce
    });
    due.forEach(function (r) { writeRow_(sh, OUTBOX_HEAD, r); });
  }
  pruneOutbox_(sh, rows);
}

function pruneOutbox_(sh, rows) {
  if (rows.length < 800) return;
  var cutoff = Date.now() - 7 * 86400000;
  var k = 0;
  while (k < rows.length && rows[k].sentAt && Date.parse(rows[k].createdAt) < cutoff) k++;
  if (k > 0) sh.deleteRows(2, k);
}

/** Posts to a channel; later posts about the same task go in the first post's thread. */
function postInTaskThread_(channel, taskId, text) {
  var sh = auxSheet_(SLACK_THREADS, THREADS_HEAD);
  var hit = taskId ? readRows_(sh, THREADS_HEAD).filter(function (r) { return r.taskId === taskId && r.channel === channel; })[0] : null;
  var payload = { channel: channel, text: text, unfurl_links: false };
  if (hit) payload.thread_ts = hit.ts;
  var res = slackApi_('chat.postMessage', payload);
  if (res && res.ok && !hit && taskId) appendRows_(sh, THREADS_HEAD, [{ taskId: taskId, channel: res.channel || channel, ts: res.ts }]);
  return res;
}

/* ==========================================================================
   Worker (every minute)
   ========================================================================== */
function slackWorker() {
  if (!PROPS.getProperty('SLACK_BOT_TOKEN')) return;
  var cache = CacheService.getScriptCache();
  if (cache.get('slackWorkerRunning')) return; // previous run still going
  cache.put('slackWorkerRunning', '1', 240);
  try {
    try { flushOutbox_(); } catch (e) { console.warn('Slack outbox: ' + (e && e.stack || e)); }
    try { captureFromSlack_(); } catch (e) { console.warn('Slack capture: ' + (e && e.stack || e)); }
  } finally {
    cache.remove('slackWorkerRunning');
  }
}

/* ==========================================================================
   Capture: Slack message -> draft in thread -> ✅ -> task
   ========================================================================== */
function slackBotId_() {
  var id = PROPS.getProperty('SLACK_BOT_USER');
  if (id) return id;
  var r = slackApi_('auth.test', {});
  if (r && r.ok && r.user_id) { PROPS.setProperty('SLACK_BOT_USER', r.user_id); return r.user_id; }
  return null;
}

function captureFromSlack_() {
  var state = readAll_();
  // team channels with "let people add tasks" on, plus extra channels exec added in Settings (each with a default team)
  var watched = state.teams.filter(function (t) { return !t.deleted && t.slackWatch && t.slackChannel; })
    .map(function (t) { return { id: t.id, name: t.name, slackChannel: t.slackChannel, isTeam: true }; });
  slackExtraChannels_().forEach(function (x) {
    if (!TrackerCore.team(state, x.team) || watched.some(function (w) { return w.slackChannel === x.channel; })) return;
    watched.push({ id: x.team, name: x.label || x.channel, slackChannel: x.channel, isTeam: false });
  });
  // "@Tracker report" also works in every other team channel and in the reports channel (reports only, no task drafts)
  var seenCh = function (c) { return watched.some(function (w) { return w.slackChannel === c; }); };
  state.teams.forEach(function (t) {
    if (!t.deleted && t.slackChannel && !seenCh(t.slackChannel)) watched.push({ id: t.id, name: t.name, slackChannel: t.slackChannel, isTeam: true, reportOnly: true });
  });
  var rc = reportsChannel_();
  if (/^[CG]/.test(rc) && !seenCh(rc)) watched.push({ id: null, name: 'reports', slackChannel: rc, isTeam: false, reportOnly: true });
  var pendingSh = auxSheet_(SLACK_PENDING, PENDING_HEAD);
  var pending = readRows_(pendingSh, PENDING_HEAD);
  var open = pending.filter(function (p) { return p.status === 'pending'; });
  if (!watched.length && !open.length) return;
  var botId = slackBotId_();
  var known = {};
  pending.forEach(function (p) { known[p.channel + '|' + p.msgTs] = true; });
  var nowS = Date.now() / 1000;

  watched.forEach(function (team) {
    var ch = team.slackChannel;
    var res = slackApiGet_('conversations.history', { channel: ch, oldest: String(Math.floor(nowS - 86400)), limit: 100 });
    if (!res || !res.ok) { if (team.reportOnly && res && res.error === 'not_in_channel') return; console.warn('Slack history for ' + team.name + ' failed: ' + (res && res.error) + (res && res.error === 'not_in_channel' ? ' (type /invite @Tracker in the channel)' : '')); return; }
    var cursorKey = 'SLACK_CURSOR_' + ch;
    var msgs = (res.messages || []).slice().sort(function (a, b) { return Number(a.ts) - Number(b.ts); });
    // everything up to the start of the previous run has been looked at; first run: start from now
    var cursor = PROPS.getProperty(cursorKey) || String(nowS);
    var mentionTag = botId ? '<@' + botId + '>' : null;
    var handled = 0, threadChecks = 0;
    msgs.forEach(function (m) {
      if (handled >= MAX_NEW_MESSAGES_PER_RUN) return;
      if (m.subtype || m.bot_id || (botId && m.user === botId) || !m.text || known[ch + '|' + m.ts]) return;
      // 0. "@Tracker report" -> a status report in the thread
      var mentionedNow = !!mentionTag && Number(m.ts) > Number(cursor) && m.text.indexOf(mentionTag) !== -1;
      if (mentionedNow && reportCommand_(state, m.text, mentionTag)) {
        handled++;
        postReport_(state, team, ch, m.ts, reportCommand_(state, m.text, mentionTag), m.ts);
        return;
      }
      // 1. someone reacted 📥 (inbox tray) to the message
      var tray = !team.reportOnly && (m.reactions || []).some(function (r) { return r.name === 'inbox_tray'; });
      // 2. a new message that @mentions the bot
      var mentioned = !team.reportOnly && mentionedNow;
      // 3. a new reply in the message's thread that @mentions the bot ("@Tracker add this")
      var context = [];
      var threadAsk = false;
      if (!tray && !mentioned && mentionTag && m.latest_reply && Number(m.latest_reply) > Number(cursor) && threadChecks < 10) {
        threadChecks++;
        var rep = slackApiGet_('conversations.replies', { channel: ch, ts: m.ts, limit: 100 });
        var replies = rep && rep.ok ? (rep.messages || []).filter(function (x) { return x.ts !== m.ts && !x.bot_id && x.user !== botId && !x.subtype; }) : [];
        var asks = replies.filter(function (x) { return Number(x.ts) > Number(cursor) && String(x.text || '').indexOf(mentionTag) !== -1; });
        var lastAsk = asks[asks.length - 1];
        var cmd = lastAsk && reportCommand_(state, lastAsk.text, mentionTag);
        if (cmd) { handled++; postReport_(state, team, ch, m.ts, cmd, lastAsk.ts); return; }
        threadAsk = !team.reportOnly && asks.length > 0;
        if (threadAsk) context = replies;
      }
      if (!tray && !mentioned && !threadAsk) return;
      handled++;
      var draft = draftFromSlack_(state, team, m, context, true, null);
      if (!draft) return;
      var bot = slackApi_('chat.postMessage', { channel: ch, thread_ts: m.ts, text: draftText_(state, draft), unfurl_links: false });
      if (!bot || !bot.ok) return;
      slackApi_('reactions.add', { channel: ch, timestamp: bot.ts, name: 'white_check_mark' });
      slackApi_('reactions.add', { channel: ch, timestamp: bot.ts, name: 'x' });
      appendRows_(pendingSh, PENDING_HEAD, [{ id: TrackerCore.uid('sp'), createdAt: new Date().toISOString(), channel: ch, msgTs: m.ts, botTs: bot.ts, status: 'pending', team: team.id, draft: JSON.stringify(draft), lastSeenTs: bot.ts, requestedBy: m.user || '', taskId: '', label: team.isTeam ? '' : team.name }]);
      known[ch + '|' + m.ts] = true;
    });
    PROPS.setProperty(cursorKey, String(nowS));
  });

  readRows_(pendingSh, PENDING_HEAD).filter(function (p) { return p.status === 'pending'; }).forEach(function (p) {
    try { handlePending_(state, p, pendingSh, botId); } catch (e) { console.warn('Slack draft ' + p.id + ': ' + e); }
  });
}

function handlePending_(state, p, sh, botId) {
  if (Date.now() - Date.parse(p.createdAt) > PENDING_TTL_MS) {
    slackApi_('chat.delete', { channel: p.channel, ts: p.botTs });
    p.status = 'expired'; writeRow_(sh, PENDING_HEAD, p); return;
  }
  var res = slackApiGet_('conversations.replies', { channel: p.channel, ts: p.msgTs, limit: 100 });
  if (!res || !res.ok) return;
  var msgs = res.messages || [];
  var parent = msgs.filter(function (m) { return m.ts === p.msgTs; })[0];
  var botMsg = msgs.filter(function (m) { return m.ts === p.botTs; })[0];
  if (!botMsg || !parent) { p.status = 'gone'; writeRow_(sh, PENDING_HEAD, p); return; }
  var reacted = function (names) {
    var users = [];
    (botMsg.reactions || []).forEach(function (r) { if (names.indexOf(r.name) !== -1) users = users.concat((r.users || []).filter(function (u) { return u !== botId; })); });
    return users;
  };
  var yes = reacted(['white_check_mark', 'heavy_check_mark', 'ballot_box_with_check']);
  var no = reacted(['x', 'negative_squared_cross_mark']);
  if (no.length && !yes.length) {
    slackApi_('chat.delete', { channel: p.channel, ts: p.botTs });
    p.status = 'dismissed'; writeRow_(sh, PENDING_HEAD, p); return;
  }
  var tm0 = TrackerCore.team(state, p.team);
  var team = { id: p.team, name: p.label || (tm0 ? tm0.name : p.team), isTeam: !p.label };
  var draft = parse_(p.draft) || {};
  var humans = msgs.filter(function (m) { return m.ts !== p.msgTs && m.ts !== p.botTs && !m.bot_id && m.user !== botId && !m.subtype; });
  var fresh = humans.filter(function (m) { return Number(m.ts) > Number(p.lastSeenTs); });
  if (fresh.length) {
    var updated = draftFromSlack_(state, team, parent, humans, true, draft);
    if (updated) {
      draft = updated;
      p.draft = JSON.stringify(draft);
      slackApi_('chat.update', { channel: p.channel, ts: p.botTs, text: draftText_(state, draft) });
    }
    p.lastSeenTs = fresh[fresh.length - 1].ts;
    writeRow_(sh, PENDING_HEAD, p);
  }
  if (!yes.length) return;

  var adder = null;
  for (var i = 0; i < yes.length && !adder; i++) adder = slackUserToPerson_(state, yes[i]);
  if (!adder) {
    var warnKey = 'slackWarned:' + p.id;
    var cache = CacheService.getScriptCache();
    if (!cache.get(warnKey)) {
      slackApi_('chat.postEphemeral', { channel: p.channel, user: yes[0], thread_ts: p.msgTs, text: 'Only people on the tracker roster can add tasks. Ask an exec to add your UChicago email (or your Slack member ID) to your tracker profile.' });
      cache.put(warnKey, '1', 21600);
    }
    return;
  }
  var permalink = '';
  var pl = slackApiGet_('chat.getPermalink', { channel: p.channel, message_ts: p.msgTs });
  if (pl && pl.ok) permalink = pl.permalink;
  var quoted = slackPlain_(state, parent.text);
  var notes = (draft.notes ? draft.notes + '\n\n' : '') + 'From Slack (#' + team.name + '): “' + TrackerCore.clip(quoted, 800) + '”';
  var taskId = TrackerCore.uid('t');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var fresh2, r;
  try {
    fresh2 = readAll_();
    var op = { type: 'createTask', task: {
      id: taskId, title: draft.title || TrackerCore.clip(quoted, 120), team: TrackerCore.team(fresh2, draft.team) ? draft.team : team.id,
      owner: draft.owner && TrackerCore.person(fresh2, draft.owner) ? draft.owner : null, dueDate: draft.due || null, priority: draft.priority || 'med',
      description: notes, links: permalink ? [{ id: TrackerCore.uid('l'), title: 'Slack thread', url: permalink, kind: 'slack', addedBy: adder.id, at: TrackerCore.nowIso() }] : []
    } };
    r = TrackerCore.applyOp(fresh2, op, adder.id);
    if (r.ok) { writeItems_('tasks', [TrackerCore.task(fresh2, taskId)]); SpreadsheetApp.flush(); }
  } finally {
    lock.releaseLock();
  }
  if (!r.ok) {
    slackApi_('chat.postEphemeral', { channel: p.channel, user: yes[0], thread_ts: p.msgTs, text: 'Couldn’t add that task: ' + r.error });
    return;
  }
  try { notify_(fresh2, r.events); } catch (e) { console.warn('notify after Slack capture: ' + e); }
  var t = TrackerCore.task(fresh2, taskId);
  var owner = TrackerCore.person(fresh2, t.owner);
  slackApi_('chat.update', { channel: p.channel, ts: p.botTs, text: '*Added to the tracker* by ' + slackEscape_(adder.name) + ': <' + taskLink_(taskId) + '|' + slackEscape_(t.title) + '>' +
    ' · Owner: ' + (owner ? slackEscape_(owner.name) : '_not set_') + ' · Due: ' + (t.dueDate ? fmtSlackDate_(t.dueDate) : '_not set_') });
  p.status = 'added'; p.taskId = taskId;
  writeRow_(sh, PENDING_HEAD, p);
}

// Built from the date's own parts, so it never shifts a day across time zones.
function fmtSlackDate_(k) {
  var d = TrackerCore.parseDateKey(k);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getDate();
}

function draftText_(state, d) {
  var team = TrackerCore.team(state, d.team);
  var owner = d.owner ? TrackerCore.person(state, d.owner) : null;
  return '*Add this to the tracker?*\n' +
    '>*' + slackEscape_(d.title || '(untitled)') + '*\n' +
    '>' + slackEscape_(team ? team.name : d.team) + ' · Owner: ' + (owner ? slackEscape_(owner.name) : '_not set_') + ' · Due: ' + (d.due ? fmtSlackDate_(d.due) : '_not set_') + (d.priority && d.priority !== 'med' ? ' · ' + d.priority + ' priority' : '') + '\n' +
    'Click the check mark below to add it, or the X to dismiss. ' + (d.question ? '_' + slackEscape_(d.question) + '_ Reply in this thread.' : 'Reply in this thread to change anything.') +
    (d.aiUnavailable ? '\n_(To let me read replies and fill in details, an exec can add a Claude API key in the tracker’s Apps Script settings.)_' : '');
}

/* ---------- Slack users and text ---------- */
function slackUserToPerson_(state, slackId) {
  if (!slackId) return null;
  var direct = TrackerCore.activePeople(state).filter(function (p) { return p.slackId === slackId; })[0];
  if (direct) return direct;
  var email = slackUserEmail_(slackId);
  return email ? TrackerCore.personByEmail(state, email) : null;
}
function slackUserEmail_(slackId) {
  var cache = CacheService.getScriptCache();
  var key = 'slackEmail:' + slackId;
  var hit = cache.get(key);
  if (hit) return hit === '-' ? null : hit;
  var r = slackApiGet_('users.info', { user: slackId });
  var email = r && r.ok && r.user && r.user.profile ? r.user.profile.email || null : null;
  var name = r && r.ok && r.user ? (r.user.profile && (r.user.profile.real_name || r.user.profile.display_name)) || r.user.name : null;
  cache.put(key, email || '-', 21600);
  if (name) cache.put('slackName:' + slackId, name, 21600);
  return email;
}
function slackUserName_(state, slackId) {
  var p = slackUserToPerson_(state, slackId);
  if (p) return p.name;
  var n = CacheService.getScriptCache().get('slackName:' + slackId);
  return n || 'someone';
}
/** Slack markup -> plain text with roster names. */
function slackPlain_(state, text) {
  return String(text || '')
    .replace(/<@([A-Z0-9]+)(\|[^>]*)?>/g, function (m, id) { return '@' + slackUserName_(state, id); })
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, '#$1')
    .replace(/<!(here|channel|everyone)>/g, '@$1')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/* ---------- drafting with Claude ---------- */
function draftFromSlack_(state, team, msg, replies, explicit, prev) {
  var text = slackPlain_(state, msg.text);
  var botName = '@' + slackUserName_(state, PROPS.getProperty('SLACK_BOT_USER') || '');
  text = text.split(botName).join('').trim();
  var teams = state.teams.filter(function (t) { return !t.deleted; });
  if (!PROPS.getProperty('ANTHROPIC_API_KEY')) {
    if (!explicit) return null;
    if (prev) return prev; // can't read replies without Claude
    var mentioned = null;
    var ids = String(msg.text || '').match(/<@([A-Z0-9]+)/g) || [];
    for (var i = 0; i < ids.length && !mentioned; i++) mentioned = slackUserToPerson_(state, ids[i].slice(2));
    return { title: TrackerCore.clip(text.split('\n')[0], 120), team: team.id, owner: mentioned ? mentioned.id : null, due: null, priority: 'med', notes: '', question: null, aiUnavailable: true };
  }
  var roster = TrackerCore.activePeople(state).map(function (p) { return '- ' + p.name + ' (' + (p.title || p.role) + '; teams: ' + p.teams.join(', ') + ')'; }).join('\n');
  var teamList = teams.map(function (t) { return '- ' + t.id + ': ' + t.name + (t.description ? ' (' + t.description + ')' : ''); }).join('\n');
  var thread = (replies || []).map(function (r) { return '- ' + slackUserName_(state, r.user) + ': ' + slackPlain_(state, r.text); }).join('\n');
  var userText = 'Today is ' + Utilities.formatDate(new Date(), 'America/Chicago', 'yyyy-MM-dd (EEEE)') + ', America/Chicago.\n' +
    'Slack channel: #' + team.name + (team.isTeam === false ? ' (a shared channel, not one team\'s; pick the team the work belongs to, and use "' + team.id + '" if it\'s unclear).' : ' (team id "' + team.id + '").') + '\n\nTeams:\n' + teamList + '\n\nPeople on the roster:\n' + roster +
    '\n\nMessage from ' + slackUserName_(state, msg.user) + ':\n"""\n' + text + '\n"""' +
    (thread ? '\n\nReplies in its thread, oldest first (they override the message where they differ):\n' + thread : '') +
    (prev ? '\n\nCurrent draft (update it with anything new from the replies): ' + JSON.stringify({ title: prev.title, team: prev.team, owner_name: prev.owner ? (TrackerCore.person(state, prev.owner) || {}).name || null : null, due: prev.due, priority: prev.priority, notes: prev.notes }) : '') +
    '\n\n' + (explicit ? 'Someone asked to turn this into a task, so set is_action_item to true.' : 'First decide is_action_item: true only if the message asks for or assigns a concrete piece of work someone in the group still needs to do. Greetings, chit-chat, FYIs, announcements of finished work and questions answered in the message itself are not action items.');
  var out = claudeJson_(DRAFT_SYSTEM_PROMPT, userText, draftSchema_(teams.map(function (t) { return t.id; })));
  if (!out) return explicit ? (prev || { title: TrackerCore.clip(text.split('\n')[0], 120), team: team.id, owner: null, due: null, priority: 'med', notes: '', question: null }) : null;
  if (!explicit && !out.is_action_item) return null;
  var owner = out.owner_name ? cl_person_(state, out.owner_name) : null;
  return {
    title: TrackerCore.clip(String(out.title || text).replace(/\s+/g, ' ').trim(), 150),
    team: out.team && TrackerCore.team(state, out.team) ? out.team : team.id,
    owner: owner ? owner.id : null,
    due: /^\d{4}-\d{2}-\d{2}$/.test(String(out.due || '')) ? out.due : null,
    priority: ['low', 'med', 'high', 'urgent'].indexOf(out.priority) !== -1 ? out.priority : 'med',
    notes: String(out.notes || '').trim(),
    question: out.question ? String(out.question).trim() : null
  };
}

var DRAFT_SYSTEM_PROMPT = [
  'You turn Slack messages from a student organization (the AI Safety Group @ UChicago XLab) into tasks for its task tracker.',
  'Fill in the task fields:',
  '- title: a short imperative task title (under 80 characters), e.g. "Book Ida Noyes for the Jan 21 talk".',
  '- team: the team id the work belongs to; usually the channel\'s team.',
  '- owner_name: the one person responsible, only when the message or replies clearly assign it (e.g. "@Grace can you…", "I\'ll do it" from a named person). Use the exact name from the roster, or null.',
  '- due: the due date as YYYY-MM-DD when a date or day is stated or clearly implied (resolve "Friday", "next week", "before the talk on the 21st" against today\'s date), otherwise null.',
  '- priority: "med" unless the message signals urgency ("urgent", "ASAP", "today") or that it can wait ("low priority", "whenever").',
  '- notes: one to three short sentences of useful context from the message and replies that the title doesn\'t already say; empty string if none.',
  '- question: one short, friendly question asking for the most important missing detail (usually who owns it or when it\'s due), or null if nothing important is missing.'
].join('\n');

function draftSchema_(teamIds) {
  return {
    type: 'object', additionalProperties: false,
    required: ['is_action_item', 'title', 'team', 'owner_name', 'due', 'priority', 'notes', 'question'],
    properties: {
      is_action_item: { type: 'boolean' },
      title: { type: 'string' },
      team: { type: 'string', enum: teamIds },
      owner_name: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      due: { anyOf: [{ type: 'string', format: 'date' }, { type: 'null' }] },
      priority: { type: 'string', enum: ['low', 'med', 'high', 'urgent'] },
      notes: { type: 'string' },
      question: { anyOf: [{ type: 'string' }, { type: 'null' }] }
    }
  };
}

/** One Messages API call with a JSON-schema response. Returns the parsed object, or null on any problem. */
function claudeJson_(system, userText, schema) {
  var key = PROPS.getProperty('ANTHROPIC_API_KEY');
  if (!key) return null;
  var body = {
    model: PROPS.getProperty('CLAUDE_MODEL') || 'claude-opus-5-5',
    max_tokens: 4000,
    system: system,
    messages: [{ role: 'user', content: userText }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: schema } },
    fallbacks: 'default' // if a safety classifier declines, the API retries on a fallback model
  };
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(body),
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' }
  });
  var code = res.getResponseCode();
  if (code >= 300) { console.warn('Claude API ' + code + ': ' + res.getContentText().slice(0, 300)); return null; }
  var j;
  try { j = JSON.parse(res.getContentText()); } catch (e) { return null; }
  if (j.stop_reason === 'refusal' || j.stop_reason === 'max_tokens') { console.warn('Claude stop_reason ' + j.stop_reason); return null; }
  var text = (j.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  try { return JSON.parse(text); } catch (e) { console.warn('Claude returned non-JSON'); return null; }
}

/* ---------- settings from the app (exec only) ---------- */
/* ---------- "@Tracker report" ---------- */
// Returns {teams: [ids] | null (= the channel's own team, or all teams)} when the message is just a
// report request ("@Tracker report", "status", "summary", optionally a team name or "all"), else null.
function reportCommand_(state, text, mentionTag) {
  var t = String(text || '').split(mentionTag).join(' ').replace(/<[^>]*>/g, ' ').replace(/[.!?]+$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  var m = /^(?:please |can i get |can you give me |give me |send |show |post )?(?:a |the |me )?(status report|weekly report|daily report|report|status|summary)(?: (?:for|on|of))?(?: (.*))?$/.exec(t);
  if (!m) return null;
  var rest = String(m[2] || '').replace(/^#/, '').replace(/^the /, '').replace(/ (team|channel)$/, '').replace(/ please$/, '').trim();
  if (!rest) return { teams: null };
  if (/^(all|everything|all teams|everyone|every team)$/.test(rest)) return { teams: state.teams.filter(function (x) { return !x.deleted; }).map(function (x) { return x.id; }) };
  var team = state.teams.filter(function (x) { return !x.deleted && (x.id === rest || x.name.toLowerCase() === rest); })[0];
  return team ? { teams: [team.id] } : null;
}
function postReport_(state, team, channel, threadTs, cmd, askTs) {
  // answer each request once, even if Slack shows it again in the next run
  var cache = CacheService.getScriptCache(), key = 'report:' + channel + ':' + (askTs || threadTs);
  if (cache.get(key)) return;
  cache.put(key, '1', 21600);
  var ids = cmd.teams || (team.isTeam && team.id ? [team.id] : state.teams.filter(function (x) { return !x.deleted; }).map(function (x) { return x.id; }));
  slackApi_('chat.postMessage', { channel: channel, thread_ts: threadTs, text: reportText_(state, ids), unfurl_links: false });
}
function reportText_(state, teamIds) {
  var today = TrackerCore.todayKey();
  var weekOut = TrackerCore.addDays(today, 7);
  var line = function (t) {
    var owner = TrackerCore.person(state, t.owner);
    return '• <' + taskLink_(t.id) + '|' + slackEscape_(t.title) + '>' + (owner ? ' · ' + slackEscape_(owner.name) : '') + (t.dueDate ? ' · due ' + fmtSlackDate_(t.dueDate) : '');
  };
  var list = function (label, tasks) {
    if (!tasks.length) return '';
    var shown = tasks.slice(0, 8).map(line).join('\n');
    return '*' + label + ' (' + tasks.length + ')*\n' + shown + (tasks.length > 8 ? '\n_…and ' + (tasks.length - 8) + ' more_' : '');
  };
  var blocks = teamIds.map(function (id) {
    var tm = TrackerCore.team(state, id);
    if (!tm) return '';
    var d = TrackerCore.teamDigest(state, id, today);
    var soon = d.open.filter(function (t) { return t.dueDate && t.dueDate >= today && t.dueDate <= weekOut; })
      .sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : 1; });
    var parts = [list('Overdue', d.overdue), list('Blocked', d.blocked), list('Waiting on help', d.help), list('Due in the next 7 days', soon), list('No owner', d.unowned), list('No check-in in ' + TrackerCore.STALE_DAYS + '+ days', d.stale)].filter(Boolean);
    var head = '*' + slackEscape_(tm.name) + '*: ' + d.open.length + ' open · ' + d.doneThisWeek.length + ' done in the last 7 days';
    if (teamIds.length > 1 && !parts.length) return head + ' · all clear';
    return head + '\n' + (parts.length ? parts.join('\n') : 'All clear: nothing overdue, blocked, waiting on help or due this week.');
  }).filter(Boolean);
  return '*Tracker report*\n\n' + blocks.join('\n\n') + '\n\n<' + appUrl_() + '|Open the tracker>';
}

function slackExtraChannels_() {
  var list = parse_(PROPS.getProperty('SLACK_EXTRA_CHANNELS'));
  return Array.isArray(list) ? list : [];
}
function saveSlackSettings(s) {
  requireExec_('change Slack settings');
  s = s || {};
  if ('extraChannels' in s) {
    var teams = readCollection_('teams').filter(function (t) { return !t.deleted; });
    var clean = [];
    var list = Array.isArray(s.extraChannels) ? s.extraChannels : [];
    for (var i = 0; i < list.length; i++) {
      var x = list[i] || {};
      var ch = String(x.channel || '').trim();
      if (!/^[CG][A-Z0-9]{6,}$/.test(ch)) return { error: '“' + ch + '” doesn’t look like a Slack channel ID (it starts with C, e.g. C0123ABCD).' };
      if (!teams.some(function (t) { return t.id === x.team; })) return { error: 'Pick a default team for #' + (x.label || ch) + '.' };
      if (clean.some(function (c) { return c.channel === ch; })) continue;
      clean.push({ channel: ch, label: String(x.label || '').replace(/^#/, '').trim().slice(0, 60) || ch, team: x.team });
    }
    PROPS.setProperty('SLACK_EXTRA_CHANNELS', JSON.stringify(clean));
  }
  if ('dailyDms' in s) {
    if (s.dailyDms) PROPS.setProperty('SLACK_DAILY_DMS', 'on'); else PROPS.deleteProperty('SLACK_DAILY_DMS');
  }
  if ('reportsChannel' in s) {
    var r = String(s.reportsChannel || '').trim();
    if (r && r !== 'off' && !/^[CG][A-Z0-9]{6,}$/.test(r)) return { error: 'That doesn’t look like a Slack channel ID (it starts with C, e.g. C0123ABCD).' };
    if (r) PROPS.setProperty('SLACK_REPORTS_CHANNEL', r); else PROPS.deleteProperty('SLACK_REPORTS_CHANNEL');
  }
  if ('winsChannel' in s) {
    var v = String(s.winsChannel || '').trim();
    if (v && !/^[CG][A-Z0-9]{6,}$/.test(v)) return { error: 'That doesn’t look like a Slack channel ID (it starts with C, e.g. C0123ABCD).' };
    if (v) PROPS.setProperty('SLACK_WINS_CHANNEL', v); else PROPS.deleteProperty('SLACK_WINS_CHANNEL');
  }
  return { ok: true, integrations: integrations_(TrackerCore.personByEmail({ people: readCollection_('people') }, currentEmail_())) };
}
