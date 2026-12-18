/* Tracker bulk task import: paste a list (quick-add style lines, or cells copied from a
   spreadsheet with a header row), check the preview, import. Everything goes through the
   same createTask / upsert ops as the rest of the app, so permissions and sync are unchanged. */
(function (App) {
  'use strict';
  var C = App.C, esc = App.esc, icon = App.icon, A = App.actions;
  var MAX_ROWS = 200;

  function st() { return App.S.state; }
  function norm(s) { return String(s == null ? '' : s).trim().toLowerCase(); }
  function teams() { return App.views.liveTeams(); }

  /* ---------- lookups ---------- */
  function findPerson(v) {
    v = norm(v).replace(/^@/, '');
    if (!v) return null;
    var ppl = C.activePeople(st());
    var hit = ppl.filter(function (p) { return p.email && p.email.toLowerCase() === v; })[0] ||
      ppl.filter(function (p) { return p.name.toLowerCase() === v; })[0];
    if (hit) return hit;
    var firsts = ppl.filter(function (p) { return p.name.toLowerCase().split(' ')[0] === v; });
    if (firsts.length === 1) return firsts[0];
    var pre = ppl.filter(function (p) { return p.name.toLowerCase().indexOf(v) === 0; });
    if (pre.length === 1) return pre[0];
    // nicknames: "jackie" finds jackiehuang@uchicago.edu
    var em = ppl.filter(function (p) { return p.email && p.email.split('@')[0].indexOf(v.replace(/\s+/g, '')) === 0; });
    return em.length === 1 ? em[0] : null;
  }
  function findTeam(v) {
    v = norm(v).replace(/^#/, '');
    if (!v) return null;
    var ts = teams();
    return ts.filter(function (t) { return t.id === v || t.name.toLowerCase() === v; })[0] ||
      ts.filter(function (t) { return t.name.toLowerCase().indexOf(v) === 0; })[0] || null;
  }
  function findProject(v, teamId) {
    v = norm(v);
    if (!v) return null;
    var ps = App.views.liveProjects();
    function pick(list) { return list.filter(function (p) { return !teamId || p.team === teamId; })[0] || list[0] || null; }
    return pick(ps.filter(function (p) { return p.name.toLowerCase() === v; })) ||
      pick(ps.filter(function (p) { return p.name.toLowerCase().indexOf(v) === 0; }));
  }
  function findChecklist(v) {
    v = norm(v);
    if (!v) return null;
    var ts = st().templates.filter(function (t) { return !t.deleted; });
    return ts.filter(function (t) { return t.name.toLowerCase() === v; })[0] ||
      ts.filter(function (t) { return t.name.toLowerCase().indexOf(v) === 0; })[0] || null;
  }
  var PRIO = { low: 'low', med: 'med', medium: 'med', normal: 'med', high: 'high', urgent: 'urgent' };
  var STATUS = { 'to do': 'todo', todo: 'todo', 'not started': 'todo', 'in progress': 'doing', doing: 'doing', started: 'doing', blocked: 'blocked', review: 'review', 'in review': 'review', done: 'done', complete: 'done', completed: 'done' };

  /* ---------- parsing ---------- */
  var KEYS = {
    title: 'title', task: 'title', name: 'title', 'task name': 'title',
    owner: 'owner', assignee: 'owner', 'assigned to': 'owner', who: 'owner', person: 'owner',
    due: 'due', 'due date': 'due', deadline: 'due', date: 'due',
    start: 'start', 'start date': 'start',
    priority: 'priority', prio: 'priority',
    status: 'status', team: 'team', project: 'project',
    checklist: 'checklist', template: 'checklist',
    notes: 'notes', note: 'notes', description: 'notes', details: 'notes',
    steps: 'steps', subtasks: 'steps'
  };

  /* Returns [{ key, fields: {text, owner, ...}, steps: [string] }] */
  function splitInput(text) {
    var lines = String(text || '').replace(/\r/g, '').split('\n');
    while (lines.length && !lines[0].trim()) lines.shift();
    if (!lines.length) return [];
    // spreadsheet paste: tab-separated with a header row naming the columns
    if (lines[0].indexOf('\t') !== -1) {
      var head = lines[0].split('\t').map(function (h) { return KEYS[norm(h)] || null; });
      if (head.indexOf('title') !== -1) {
        return lines.slice(1).filter(function (l) { return l.trim(); }).map(function (l) {
          var cells = l.split('\t');
          var f = {};
          head.forEach(function (k, i) { if (k && cells[i] !== undefined && cells[i].trim()) f[k] = cells[i].trim(); });
          var steps = f.steps ? f.steps.split(/\s*;\s*/).filter(Boolean) : [];
          f.text = f.title || '';
          delete f.title; delete f.steps;
          return { key: l, fields: f, steps: steps };
        });
      }
    }
    // line mode: one task per line, indented or bulleted lines underneath become its steps
    var items = lines.filter(function (l) { return l.trim(); }).map(function (l) {
      var m = /^([ \t]*)(.*)$/.exec(l);
      var indent = m[1].replace(/\t/g, '    ').length;
      var body = m[2];
      var bullet = /^([-*•]|\d+[.)]|\[[ xX]\])\s+/.test(body);
      body = body.replace(/^([-*•]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s*/, '');
      return { indent: indent, bullet: bullet, body: body.trim(), raw: l };
    });
    var base = Math.min.apply(null, items.map(function (i) { return i.indent; }));
    var plainTop = items.some(function (i) { return i.indent === base && !i.bullet; });
    var out = [];
    items.forEach(function (it) {
      var isStep = it.indent > base || (plainTop && it.bullet && it.indent === base);
      if (isStep && out.length) { out[out.length - 1].steps.push(it.body); return; }
      var segs = it.body.split(/\s+\|\s+/);
      var f = { text: segs.shift() };
      var extra = [];
      segs.forEach(function (sg) {
        var m = /^([a-z][a-z ]*?)\s*:\s*(.*)$/i.exec(sg);
        var k = m && KEYS[norm(m[1])];
        if (k && k !== 'title') {
          if (k === 'steps') extra = extra.concat(m[2].split(/\s*;\s*/).filter(Boolean));
          else f[k] = m[2].trim();
        } else {
          f.notes = (f.notes ? f.notes + '\n' : '') + sg;
        }
      });
      out.push({ key: it.raw, fields: f, steps: extra });
    });
    return out;
  }

  function resolve(items, defaults, existingTitles) {
    var newProjects = {};
    var rows = items.slice(0, MAX_ROWS).map(function (item) {
      var f = item.fields, w = [], e = [];
      var q = App.parseQuick(f.text || '');
      var title = q.title;
      var left = /(^|\s)@([\w.'-]+)/.exec(title);
      if (left) w.push('@' + left[2] + ' didn’t match anyone, so it stays in the title.');
      var leftT = /(^|\s)#([a-z][\w-]*)/i.exec(title);
      if (leftT) w.push('#' + leftT[2] + ' isn’t a team.');
      if (/\sdue\s/i.test(' ' + title + ' ')) w.push('Couldn’t read the due date; it stays in the title.');

      var owner = null;
      if (f.owner) { var p = findPerson(f.owner); if (p) owner = p.id; else w.push('Owner “' + f.owner + '” didn’t match anyone.'); }
      else if (q.owner) owner = q.owner;
      else owner = defaults.owner || null;

      var team = null;
      if (f.team) { var t = findTeam(f.team); if (t) team = t.id; else w.push('Team “' + f.team + '” not found.'); }
      else if (q.team) team = q.team;

      var priority = q.priority || 'med';
      if (f.priority) { if (PRIO[norm(f.priority)]) priority = PRIO[norm(f.priority)]; else w.push('Priority “' + f.priority + '” not recognised; using Medium.'); }

      var due = q.dueDate || null;
      if (f.due) { var dk = App.parseDatePhrase(f.due); if (dk) due = dk; else w.push('Couldn’t read due date “' + f.due + '”.'); }
      var start = null;
      if (f.start) { var sk = App.parseDatePhrase(f.start); if (sk) start = sk; else w.push('Couldn’t read start date “' + f.start + '”.'); }
      if (start && due && start > due) { w.push('Start was after the due date, so it was moved to the due date.'); start = due; }

      var status = 'todo';
      if (f.status) { if (STATUS[norm(f.status)]) status = STATUS[norm(f.status)]; else w.push('Status “' + f.status + '” not recognised; using Not started.'); }

      var project = null, newProject = null;
      if (f.project) {
        var pr = findProject(f.project, team || defaults.team);
        if (pr) {
          if (team && pr.team !== team) w.push('Project “' + pr.name + '” belongs to another team, so it wasn’t added.');
          else { project = pr.id; team = team || pr.team; }
        } else {
          newProject = f.project.trim();
        }
      } else if (defaults.project) {
        var dp = C.byId(st().projects, defaults.project);
        if (dp && (!team || team === dp.team)) { project = dp.id; team = team || dp.team; }
      }
      team = team || defaults.team || null;
      if (!team) e.push('No team: add #team to the line or pick a default team above.');
      if (newProject && team) {
        var me = App.me();
        var canCreate = C.isExec(me) || C.has(me.teams, team);
        var nk = team + '|' + newProject.toLowerCase();
        if (!canCreate) { w.push('You can’t create projects for that team, so it has no project.'); newProject = null; }
        else {
          if (!newProjects[nk]) newProjects[nk] = { id: C.uid('pr'), name: newProject, team: team };
          project = newProjects[nk].id;
        }
      }

      var checklist = null;
      if (f.checklist) { checklist = findChecklist(f.checklist); if (!checklist) w.push('Checklist “' + f.checklist + '” not found.'); }
      var steps = [];
      if (checklist) {
        (checklist.steps || []).forEach(function (s) {
          steps.push(C.newStep(s.text, { due: due && typeof s.offsetDays === 'number' ? C.addDays(due, s.offsetDays) : null }));
        });
        if (!due && (checklist.steps || []).some(function (s) { return typeof s.offsetDays === 'number'; })) w.push('No due date, so the checklist steps have no dates.');
      }
      item.steps.forEach(function (txt) {
        var sq = App.parseQuick(txt);
        steps.push(C.newStep(sq.title || txt, { assignee: sq.owner || null, due: sq.dueDate || null }));
      });

      if (!title) e.push('Missing a title.');
      var dup = title && team && existingTitles[team + '|' + title.toLowerCase()];
      if (dup) w.push('A task with this title already exists on that team.');
      return {
        key: item.key, title: title, owner: owner, team: team, project: project, newProject: newProject,
        due: due, start: start, priority: priority, status: status, checklist: checklist, notes: f.notes || '',
        steps: steps, links: checklist ? (checklist.links || []) : [], warnings: w, errors: e, duplicate: !!dup
      };
    });
    return { rows: rows, newProjects: Object.keys(newProjects).map(function (k) { return newProjects[k]; }), truncated: items.length > MAX_ROWS };
  }
  App.parseImport = function (text, defaults) {
    var existing = {};
    C.activeTasks(st()).forEach(function (t) { existing[t.team + '|' + String(t.title).toLowerCase()] = true; });
    return resolve(splitInput(text), defaults || {}, existing);
  };

  /* ---------- dialog ---------- */
  A.importTasks = function (el) {
    var d = {};
    try { d = JSON.parse(el && el.dataset.defaults || 'null') || App.currentDefaults(); } catch (e) { d = App.currentDefaults(); }
    App.openImport(d);
  };

  var EXAMPLE = 'Book Ida Noyes for kickoff @grace #events !high due jan 8\n' +
    'Speaker event: evals talk @diego due jan 21 | checklist: Speaker event | project: Speaker Series\n' +
    '    Confirm the room @hannah due jan 10\n' +
    '    Order pizza due jan 20\n' +
    'Draft newsletter @jackie due fri | notes: Include the application link';

  App.openImport = function (defaults) {
    defaults = defaults || {};
    var dTeam = defaults.team || App.myTeam();
    var excluded = {};
    var last = null;
    var body =
      '<div class="stack">' +
      '<details class="imp-help"><summary><b>How to write the list</b> <span class="muted">(click to open)</span></summary><div class="hint" style="line-height:1.6;margin-top:6px">' +
      '<b>One task per line</b>, with the same shortcuts as quick add: <code>@owner</code>, <code>#team</code>, <code>!low|!med|!high|!urgent</code>, <code>due fri</code> / <code>due jan 8</code> / <code>due 1/8</code>.<br>' +
      '<b>More details</b> go after <code> | </code>: <code>project: …</code> (it’s created if it doesn’t exist), <code>checklist: …</code>, <code>start: …</code>, <code>status: …</code>, <code>notes: …</code>.<br>' +
      '<b>Steps:</b> indent a line, or start it with <code>-</code>, to make it a step of the task above. Steps take <code>@owner</code> and <code>due …</code> too.<br>' +
      '<b>From a spreadsheet:</b> copy the cells <i>including a header row</i>. Recognised columns: Task, Owner, Due, Start, Priority, Status, Team, Project, Checklist, Notes, Steps (separate steps with <code>;</code>).' +
      '</div></details>' +
      '<textarea id="imp-text" class="textarea" style="min-height:170px;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;white-space:pre" placeholder="' + esc(EXAMPLE) + '"></textarea>' +
      '<div class="row wrap-row" style="gap:10px;font-size:13px">' +
      '<label class="row" style="gap:6px">Default team <select id="imp-team" class="select" style="width:auto;padding:4px 8px">' + teams().map(function (t) { return '<option value="' + esc(t.id) + '"' + (t.id === dTeam ? ' selected' : '') + '>' + esc(t.name) + '</option>'; }).join('') + '</select></label>' +
      '<label class="row" style="gap:6px">Default project <select id="imp-project" class="select" style="width:auto;padding:4px 8px;max-width:240px"></select></label>' +
      '<label class="row" style="gap:6px">Default owner <select id="imp-owner" class="select" style="width:auto;padding:4px 8px;max-width:200px"><option value="">Nobody</option>' + C.activePeople(st()).slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === defaults.owner ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('') + '</select></label>' +
      '</div>' +
      '<label class="row" style="gap:8px;font-size:13px"><input type="checkbox" id="imp-silent" checked> Don’t send Slack notifications for these tasks (they still show up in each owner’s Inbox and My work)</label>' +
      '<div id="imp-preview"></div></div>';
    App.modal({
      title: 'Import tasks', cls: 'wide imp-modal', body: body,
      foot: '<span class="hint" id="imp-summary"></span><span class="spacer"></span><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn primary" id="imp-go" disabled>Import</button>',
      onMount: function (el, api) {
        var ta = el.querySelector('#imp-text'), teamSel = el.querySelector('#imp-team'), projSel = el.querySelector('#imp-project'), ownerSel = el.querySelector('#imp-owner');
        var go = el.querySelector('#imp-go'), prev = el.querySelector('#imp-preview'), sum = el.querySelector('#imp-summary');
        function fillProjects() {
          var ps = App.views.liveProjects(teamSel.value);
          projSel.innerHTML = '<option value="">None</option>' + ps.map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === defaults.project ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('');
        }
        fillProjects();
        function draw() {
          last = App.parseImport(ta.value, { team: teamSel.value, project: projSel.value || null, owner: ownerSel.value || null });
          var rows = last.rows;
          rows.forEach(function (r) { r.include = !r.errors.length && (excluded[r.key] === undefined ? !r.duplicate : !excluded[r.key]); });
          if (!rows.length) { prev.innerHTML = ''; sum.textContent = ''; go.disabled = true; go.textContent = 'Import'; return; }
          var html = '<div class="imp-table-wrap"><table class="table imp-table"><thead><tr><th></th><th>Task</th><th>Owner</th><th>Team · project</th><th>Due</th><th>Steps</th></tr></thead><tbody>';
          rows.forEach(function (r, i) {
            var tm = C.team(st(), r.team);
            var pr = r.project && !r.newProject ? C.byId(st().projects, r.project) : null;
            html += '<tr class="' + (r.errors.length ? 'imp-err' : r.include ? '' : 'imp-off') + '"><td><input type="checkbox" data-i="' + i + '"' + (r.include ? ' checked' : '') + (r.errors.length ? ' disabled' : '') + ' aria-label="Include"></td>' +
              '<td><div style="font-weight:600">' + esc(r.title || '(no title)') + (r.priority !== 'med' ? ' ' + App.prioPill(r.priority) : '') + (r.status !== 'todo' ? ' ' + App.statusPill(r.status) : '') + '</div>' +
              (r.notes ? '<div class="hint" style="white-space:pre-wrap">' + esc(r.notes) + '</div>' : '') +
              r.errors.map(function (m) { return '<div class="imp-msg err">' + esc(m) + '</div>'; }).join('') +
              r.warnings.map(function (m) { return '<div class="imp-msg">' + esc(m) + '</div>'; }).join('') + '</td>' +
              '<td style="white-space:nowrap">' + (r.owner ? App.avatar(r.owner, 'sm') + ' ' + esc(App.pname(r.owner)) : '<span class="muted">Nobody</span>') + '</td>' +
              '<td>' + (tm ? App.teamChip(tm.id) : '<span class="muted">-</span>') + (pr ? '<div class="hint">' + esc(pr.name) + '</div>' : r.newProject ? '<div class="hint">＋ new project “' + esc(r.newProject) + '”</div>' : '') + '</td>' +
              '<td style="white-space:nowrap">' + (r.due ? esc(App.fmtDate(r.due, { absolute: true })) : '<span class="muted">-</span>') + (r.start ? '<div class="hint">from ' + esc(App.fmtDate(r.start, { absolute: true })) + '</div>' : '') + '</td>' +
              '<td style="white-space:nowrap">' + (r.steps.length ? r.steps.length + (r.checklist ? '<div class="hint">' + esc(r.checklist.name) + '</div>' : '') : '<span class="muted">-</span>') + '</td></tr>';
          });
          html += '</tbody></table></div>';
          if (last.truncated) html += '<div class="imp-msg">Only the first ' + MAX_ROWS + ' tasks are shown. Import in smaller batches.</div>';
          prev.innerHTML = html;
          var n = rows.filter(function (r) { return r.include; }).length;
          var errs = rows.filter(function (r) { return r.errors.length; }).length;
          var newP = last.newProjects.filter(function (np) { return rows.some(function (r) { return r.include && r.project === np.id; }); }).length;
          sum.textContent = App.plural(n, 'task') + ' selected' + (newP ? ' · ' + App.plural(newP, 'new project') : '') + (errs ? ' · ' + App.plural(errs, 'line') + ' to fix' : '');
          go.disabled = !n;
          go.textContent = n ? 'Import ' + App.plural(n, 'task') : 'Import';
        }
        var timer = null;
        ta.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(draw, 150); });
        teamSel.addEventListener('change', function () { fillProjects(); draw(); });
        projSel.addEventListener('change', draw);
        ownerSel.addEventListener('change', draw);
        prev.addEventListener('change', function (e) {
          var cb = e.target.closest('input[data-i]');
          if (!cb) return;
          excluded[last.rows[+cb.dataset.i].key] = !cb.checked;
          draw();
        });
        go.onclick = function () {
          if (!last) return;
          var rows = last.rows.filter(function (r) { return r.include; });
          var silent = el.querySelector('#imp-silent').checked;
          var createdProjects = [], createdTasks = [];
          last.newProjects.forEach(function (np) {
            if (!rows.some(function (r) { return r.project === np.id; })) return;
            var tm = C.team(st(), np.team);
            if (App.dispatch({ type: 'upsert', coll: 'projects', item: { id: np.id, name: np.name, team: np.team, color: tm ? tm.color : '#64748b', description: '' } }, { quiet: true })) createdProjects.push(np.id);
          });
          rows.forEach(function (r) {
            var task = {
              id: C.uid('t'), title: r.title, team: r.team, project: r.project, owner: r.owner,
              dueDate: r.due, startDate: r.start, priority: r.priority, status: r.status, description: r.notes,
              steps: r.steps.map(function (s) { var c = C.clone(s); c.id = C.uid('s'); return c; }),
              links: r.links.map(function (l) { return { id: C.uid('l'), title: l.title, url: l.url, kind: C.linkKind(l.url), addedBy: App.S.meId, at: C.nowIso() }; })
            };
            if (App.dispatch({ type: 'createTask', task: task, silent: silent }, { quiet: true })) createdTasks.push(task.id);
          });
          api.close();
          App.render();
          if (!createdTasks.length) return;
          App.toast('Imported ' + App.plural(createdTasks.length, 'task') + (createdProjects.length ? ' and ' + App.plural(createdProjects.length, 'project') : '') + '.', {
            timeout: 12000,
            action: {
              label: 'Undo', fn: function () {
                createdTasks.forEach(function (id) { App.dispatch({ type: 'deleteTask', id: id }, { quiet: true, silent: true }); });
                createdProjects.forEach(function (id) { App.dispatch({ type: 'remove', coll: 'projects', id: id }, { quiet: true, silent: true }); });
                App.render();
                App.toast('Import undone.');
              }
            }
          });
        };
      }
    });
  };
})(App);
