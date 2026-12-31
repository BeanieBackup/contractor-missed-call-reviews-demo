(() => {
  const $ = (s, root = document) => root.querySelector(s);
  const view = $("#view");
  const dialog = $("#job-dialog");
  let state = null, period = "month", selected = null, search = "", busy = false;
  let draft = "", importPreview = "", toastTimer, editDirty = false;
  const titles = {
    overview: ["Every call. Every customer.", "See which missed calls turned into conversations and how customers felt about your work."],
    conversations: ["Customer conversations.", "Read incoming texts and reply without leaving your dashboard."],
    reviews: ["Turn finished jobs into reviews.", "Complete a job to ask for feedback. Follow up privately when something needs attention."],
    activity: ["Message activity.", "Customer messages, owner notifications, queued messages, and delivery errors."],
    simulator: ["Try the whole workflow.", "Simulate calls, texts, and completed jobs. No real messages are sent."],
    settings: ["Settings.", "Adjust your business estimates and when customers receive messages."],
  };

  const e = (v) => String(v ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const page = () => {
    const p = location.hash.slice(1);
    return Object.hasOwn(titles, p) ? p : "overview";
  };
  const fmtTime = (v) => v ? new Intl.DateTimeFormat("en-US", {
    timeZone: state.config.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(v)) : "—";
  const money = (n) => new Intl.NumberFormat("en-US", {
    style: "currency", currency: state.config.currency, maximumFractionDigits: 0,
  }).format(n);
  function phone(v) {
    if (!v) return "Unknown caller";
    const m = String(v).match(/^\+1(\d{3})(\d{3})(\d{4})$/);
    return m ? "(" + m[1] + ") " + m[2] + "-" + m[3] : v;
  }
  const initials = (name) => name ? name.split(/\s+/).slice(0, 2).map(x => x[0]).join("").toUpperCase() : "?";
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const labels = {
    "no-answer": "No answer", busy: "Busy", failed: "Failed", canceled: "Caller hung up",
    "after-hours": "After hours", textback: "Missed-call text", review: "Review request",
    reminder: "Review reminder", manual: "Owner reply", notification: "Owner alert",
    inbound: "Customer text", stop: "Opt-out", start: "Opt-in", help: "Help request",
  };
  const label = (v) => labels[v] || v || "";
  const badge = (text, type = "normal") => '<span class="badge ' + type + '">' + e(text) + "</span>";
  const statusBadge = (s) => badge(String(s || "").replace(/^./, c => c.toUpperCase()),
    s === "failed" ? "emergency" : ["queued", "sending"].includes(s) ? "soon" :
      ["canceled", "skipped"].includes(s) ? "neutral" : "normal");

  async function api(path, body) {
    const r = await fetch(path, body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "reviews-dashboard" },
      body: JSON.stringify(body),
    });
    let data = {};
    try { data = await r.json(); } catch {}
    if (r.status === 401) { location.href = "/login"; throw new Error("Please sign in."); }
    if (!r.ok) {
      const details = data.details?.errors?.map(x => "Row " + x.row + ": " + x.error).join(" ") || "";
      throw new Error((data.error || "Request failed.") + (details ? " " + details : ""));
    }
    return data;
  }
  function toast(message, bad = false) {
    const t = $("#toast");
    t.textContent = message;
    t.className = "toast show" + (bad ? " bad" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.className = "toast", 4500);
  }
  async function load() {
    state = await api("/api/state?period=" + period);
  }
  function heading(title, actions = "") {
    const p = page();
    return '<div class="heading"><div><p class="eyebrow">Missed calls &amp; review booster</p><h1>' +
      e(title || titles[p][0]) + '</h1><p class="muted">' + e(titles[p][1]) +
      '</p></div><div class="demo-actions">' + actions + "</div></div>";
  }
  function callBadge(c) {
    if (c.status === "answered") return badge("Answered");
    if (c.status === "ringing") return badge("Ringing", "soon");
    if (c.recoveredAt) return badge("Recovered", "success");
    return badge("Missed · " + label(c.reason), "soon");
  }
  function customer(name, sub) {
    return '<div class="customer"><span class="avatar">' + e(name ? initials(name) : "#") +
      '</span><div class="customer-info"><strong>' + e(name || sub) + "</strong>" +
      (name && sub ? "<small>" + e(sub) + "</small>" : "") + "</div></div>";
  }
  function threadById(id) { return state.threads.find(t => t.id === id); }
  function callTable(limit) {
    const calls = limit ? state.calls.slice(0, limit) : state.calls;
    if (!calls.length) return '<div class="empty">No calls yet.</div>';
    return '<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Received</th><th>Status</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
      calls.map(c => {
        const t = threadById(c.threadId);
        return "<tr><td>" + customer(t?.name, phone(c.phone)) + '</td><td class="nowrap">' + e(fmtTime(c.createdAt)) +
          "</td><td>" + callBadge(c) + '</td><td class="right nowrap">' +
          (t ? '<button class="text-btn" data-thread="' + e(t.id) + '">View conversation</button>' : "") +
          (c.status === "missed" && !c.recoveredAt && !c.closedAt ?
            ' <button class="text-btn muted" data-action="recover" data-id="' + e(c.id) + '">Mark recovered</button>' : "") +
          "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  function overview() {
    const s = state.stats, p = state.preferences;
    const when = period === "month" ? "this month" : "all time";
    const low = state.jobs.filter(j => j.rating && j.rating <= 3 && !j.resolvedAt);
    const recent = state.threads.filter(t => t.lastMessage).slice(0, 4);
    return heading("", '<select aria-label="Statistics period" id="period" class="control">' +
      '<option value="month"' + (period === "month" ? " selected" : "") + '>This month</option>' +
      '<option value="all"' + (period === "all" ? " selected" : "") + '>All time</option></select>') +
      '<section class="stats" aria-label="Statistics">' +
      stat("Missed calls recovered", s.recovered,
        s.missed + " missed out of " + s.calls + " calls") +
      stat("Estimated revenue saved", money(s.estimatedRevenue),
        money(p.averageJobValue) + " avg. job · " + p.estimatedConversionPercent + "% estimated conversion", true) +
      stat("Review requests sent", s.reviewsSent, s.clicked + " opened · " + s.remindersSent + " reminders sent") +
      stat("Average customer rating", s.averageRating === null ? "—" : s.averageRating.toFixed(1) + " ★",
        s.rated + " ratings received") +
      "</section>" +
      '<div class="overview"><section class="panel"><div class="panel-head"><div><h2>Recent conversations</h2><p>Texts between your customers and your business</p></div><a href="#conversations" class="text-link">View all</a></div>' +
      '<div class="recent-list">' + (recent.length ? recent.map(t =>
        '<button class="recent-item" data-thread="' + e(t.id) + '">' +
        '<span class="avatar">' + e(initials(t.name || "#")) + '</span><span class="recent-copy"><strong>' +
        e(t.name || phone(t.phone)) + "</strong><span>" + e(t.lastMessage.body) + '</span></span><span class="recent-meta">' +
        e(fmtTime(t.lastMessage.createdAt)) + (t.unread ? '<i class="dot" aria-label="Unread"></i>' : "") +
        "</span></button>").join("") : '<div class="empty">No conversations yet.</div>') +
      "</div></section>" +
      '<section class="panel"><div class="panel-head"><div><h2>Review funnel</h2><p>Completed jobs that received a request · ' + when +
      '</p></div><a href="#reviews" class="text-link">Manage</a></div><div class="funnel">' +
      [["Request sent", s.reviewsSent], ["Link opened", s.clicked], ["Rating received", s.rated], ["Sent to Google", s.google]]
        .map(([name, n]) => '<div class="funnel-row"><div><span>' + name + "</span><strong>" + n +
          '</strong></div><progress max="100" value="' + pct(n, s.reviewsSent) + '" aria-label="' + name + '"></progress></div>').join("") +
      "</div></section></div>" +
      (low.length ? '<section class="panel feedback-panel"><div class="panel-head"><div><h2>Customers who need a follow-up</h2><p>Private feedback and ratings of three stars or fewer</p></div><span class="pill">' +
        low.length + "</span></div>" + low.slice(0, 3).map(feedbackItem).join("") + "</section>" : "") +
      '<section class="panel flush"><div class="inbox-head"><div><h2>Recent calls</h2><p>Calls ring the owner for ' +
      state.config.ringTimeoutSeconds + ' seconds during business hours</p></div></div>' + callTable(8) +
      (state.calls.length > 8 ? '<details class="all-calls"><summary>Show all calls</summary>' + callTable(0) + "</details>" : "") +
      '</section><p class="footnote">A missed call counts as recovered when the customer replies by text or you mark it recovered. Estimated revenue is an illustration, not a record of actual sales.</p>';
  }

  function stat(title, value, sub, featured = false) {
    return '<div class="stat' + (featured ? " featured" : "") + '"><p>' + e(title) +
      '</p><div class="stat-value">' + e(value) + "</div><small>" + e(sub) + "</small></div>";
  }
  function feedbackItem(j) {
    return '<div class="feedback-item"><div><strong>' + e(j.name) + "</strong> " + badge(j.rating + " ★", "emergency") +
      '<p>' + e(j.feedback || "No written feedback yet.") + "</p><small>" + e(j.service) + " · " +
      e([j.phone ? phone(j.phone) : "", j.email].filter(Boolean).join(" · ")) + "</small></div>" +
      (!j.resolvedAt ? '<button class="btn outline small" data-action="resolve" data-id="' + e(j.id) + '">Mark resolved</button>' :
        badge("Resolved")) + "</div>";
  }

  function threadList() {
    const q = search.toLowerCase();
    const threads = state.threads.filter(t =>
      [t.name, t.phone, phone(t.phone), t.email].join(" ").toLowerCase().includes(q));
    return threads.length ? threads.map(t =>
      '<button class="thread-item' + (t.id === selected ? " selected" : "") + '" data-thread="' + e(t.id) + '">' +
      '<span class="avatar">' + e(initials(t.name || "#")) + '</span><span class="recent-copy"><strong>' +
      e(t.name || phone(t.phone)) + "<span>" + (t.unread ? '<i class="dot" aria-label="Unread"></i>' : "") +
      "</span></strong><span>" + e(t.lastMessage?.body || "No messages yet") + "</span></span></button>").join("") :
      '<div class="empty">No conversations found.</div>';
  }
  function conversations() {
    let t = threadById(selected);
    if (!t) {
      t = state.threads.find(x => x.lastMessage) || state.threads[0];
      selected = t?.id || null;
    }
    const messages = t ? state.messages.filter(m => m.threadId === t.id && m.audience === "customer").reverse() : [];
    return heading() + '<div class="chat-layout' + (mobileThread ? " show-thread" : "") + '">' +
      '<section class="panel thread-pane"><div class="search"><input id="thread-search" type="search" placeholder="Search conversations" aria-label="Search conversations" value="' +
      e(search) + '"></div><div id="thread-list">' + threadList() + "</div></section>" +
      '<section class="panel chat-pane">' + (t ?
        '<div class="chat-head"><button class="btn outline small mobile-only back" data-action="back">← Back</button>' +
        customer(t.name, phone(t.phone)) +
        (t.optedOut ? badge("SMS opted out", "emergency") :
          '<button class="btn outline small" data-action="optout" data-id="' + e(t.id) + '">Opt out of SMS</button>') +
        '</div><div class="chat-messages" id="chat-messages">' +
        (messages.length ? messages.map(m =>
          '<div class="bubble-row ' + (m.direction === "in" ? "incoming" : "outgoing") + '"><div class="bubble">' +
          e(m.body) + '</div><small>' + e(m.direction === "in" ? (t.name || "Customer") : label(m.kind)) +
          " · " + e(fmtTime(m.sentAt || m.createdAt)) +
          (m.direction === "out" ? " · " + e(m.status === "queued" ? "Queued for " + fmtTime(m.scheduledAt) : m.status) : "") +
          (m.error ? " · " + e(m.error) : "") + "</small></div>").join("") : '<div class="empty">No messages yet.</div>') +
        "</div>" +
        '<form id="reply-form" class="reply-form"><label for="reply" class="sr-only">Reply by SMS</label>' +
        '<textarea id="reply" name="body" rows="3" maxlength="1600" required placeholder="' +
        (t.optedOut ? "This customer opted out of text messages." : "Write a text message…") + '"' +
        (t.optedOut ? " disabled" : "") + ">" + e(draft) + "</textarea>" +
        '<div class="reply-foot"><small class="muted">' +
        (state.config.condition.quiet ? "Quiet hours: your message will be queued until messaging hours resume." :
          "Sent from your business number.") +
        '</small><button class="btn primary" type="submit"' + (t.optedOut ? " disabled" : "") + ">Send text</button></div></form>" :
        '<div class="empty">Start by receiving or simulating a call.</div>') +
      "</section></div>";
  }

  function jobMessages(j) {
    return state.messages.filter(m => m.jobId === j.id);
  }
  function reviewCell(j) {
    if (j.status === "open") return badge("Open job", "neutral");
    const ms = jobMessages(j);
    if (!ms.length) return "—";
    return ms.map(m => '<div class="delivery-line"><span>' + (m.channel === "sms" ? "SMS" : "Email") +
      (m.kind === "reminder" ? " reminder" : "") + "</span> " + statusBadge(m.status) +
      (m.error ? "<small>" + e(m.error) + "</small>" : "") +
      (m.status === "queued" ? "<small>" + e(fmtTime(m.scheduledAt)) + "</small>" : "") + "</div>").join("");
  }
  function channelOptions(value) {
    return [["sms", "Text message"], ["email", "Email"], ["both", "Text message and email"]]
      .map(([v, n]) => '<option value="' + v + '"' + (v === value ? " selected" : "") + ">" + n + "</option>").join("");
  }
  function reviews() {
    const jobs = state.jobs;
    return heading("", '<button class="btn primary" data-action="new-job">+ Add job</button>') +
      '<section class="panel flush"><div class="inbox-head"><div><h2>Jobs</h2><p>One review request per completed job and selected channel</p></div></div>' +
      (jobs.length ? '<div class="table-wrap"><table class="jobs-table"><thead><tr><th>Customer</th><th>Job</th><th>Review request</th><th>Customer response</th><th>Actions</th></tr></thead><tbody>' +
        jobs.map(j => "<tr><td data-label=\"Customer\">" + customer(j.name, j.phone ? phone(j.phone) : j.email) + "</td>" +
          "<td>" + e(j.service) + '<small class="block muted">' + e(fmtTime(j.completedAt || j.createdAt)) + "</small></td>" +
          "<td>" + reviewCell(j) + "</td><td>" +
          (j.rating ? '<strong>' + j.rating + " ★</strong>" +
            (j.feedback ? '<small class="block feedback-short">' + e(j.feedback) + "</small>" : "") :
            j.clickedAt ? badge("Link opened", "soon") : j.status === "completed" ? '<span class="muted">No response</span>' : "—") +
          '</td><td class="actions">' +
          (j.status === "open" ? '<button class="btn primary small" data-action="complete" data-id="' + e(j.id) + '">Mark complete</button>' :
            '<a class="text-link" target="_blank" rel="noopener" href="' + e("/r/" + encodeURIComponent(j.token)) + '">Rating page</a>') +
          (j.rating && j.rating <= 3 && !j.resolvedAt ?
            '<button class="text-btn" data-action="resolve" data-id="' + e(j.id) + '">Mark resolved</button>' : "") +
          "</td></tr>").join("") + "</tbody></table></div>" : '<div class="empty">No jobs yet. Add your first job to get started.</div>') +
      "</section>" +
      '<section class="panel spaced"><div class="panel-head"><div><h2>Import completed jobs</h2><p>Use a unique ID for every job to prevent duplicate review requests.</p></div>' +
      '<a class="text-link" href="/api/sample.csv">Download sample CSV</a></div>' +
      '<form id="import-form" class="stack spaced-top"><label>CSV file<input type="file" id="csv-file" accept=".csv,text/csv"></label>' +
      '<label>Or paste CSV<textarea name="csv" rows="4" spellcheck="false" placeholder="id,name,phone,email,service,channel,sms_consent,email_consent"></textarea></label>' +
      '<div class="button-row"><button class="btn outline" type="submit">Preview import</button></div></form>' +
      '<div id="import-preview"></div></section>';
  }

  function activity() {
    return heading() + '<section class="panel flush"><div class="table-wrap"><table><thead><tr><th>Time</th><th>Type</th><th>Recipient</th><th>Message</th><th>Status</th></tr></thead><tbody>' +
      state.messages.slice(0, 200).map(m => "<tr><td class=\"nowrap\">" + e(fmtTime(m.createdAt)) + "</td><td>" +
        e(label(m.kind)) + '<small class="block muted">' + (m.channel === "sms" ? "SMS" : "Email") + "</small></td><td>" +
        e(m.direction === "in" ? phone(m.from) : m.channel === "sms" ? phone(m.to) : m.to) +
        "</td><td class=\"activity-body\">" + (m.subject ? "<strong>" + e(m.subject) + "</strong><br>" : "") +
        e(m.body) + "</td><td>" + statusBadge(m.status) +
        (m.error ? '<small class="block muted">' + e(m.error) + "</small>" : "") +
        (m.status === "failed" ? '<button class="text-btn" data-action="retry" data-id="' + e(m.id) + '">Retry</button>' : "") +
        "</td></tr>").join("") +
      "</tbody></table></div></section>";
  }

  function simulator() {
    const c = state.config.condition;
    return heading() + '<section class="panel"><form id="scenario-form" class="scenario-form"><label>Simulation time<select name="scenario">' +
      [["auto", "Actual current time"], ["open", "During business hours"], ["after-hours", "After hours, before quiet hours"], ["quiet", "Quiet hours"]]
        .map(([v, n]) => '<option value="' + v + '"' + (c.scenario === v ? " selected" : "") + ">" + n + "</option>").join("") +
      '</select></label><button class="btn outline" type="submit">Apply time</button><p class="muted">Currently: ' +
      (c.open ? "business open" : "business closed") + " · " +
      (c.quiet ? "quiet hours active" : "messages can be sent") + ".</p></form></section>" +
      '<div class="two-col spaced"><section class="panel"><h2>1. Incoming call</h2><p class="muted">The call is forwarded first when the business is open.</p>' +
      '<form class="stack" data-simulate="call"><label>Caller phone<input name="phone" type="tel" required value="555-555-0180"></label>' +
      '<label>What happens?<select name="outcome"><option value="no-answer">No answer</option><option value="busy">Busy</option><option value="completed">Owner answers</option><option value="canceled">Caller hangs up</option></select></label>' +
      '<button class="btn primary">Simulate call</button></form></section>' +
      '<section class="panel"><h2>2. Customer text</h2><p class="muted">Send a reply as the customer, or send STOP to opt out.</p>' +
      '<form class="stack" data-simulate="sms"><label>Customer phone<input name="phone" type="tel" required value="555-555-0180"></label>' +
      '<label>Text message<textarea name="body" rows="3" required maxlength="1600">Can someone fix my leaking faucet today?</textarea></label>' +
      '<button class="btn primary">Simulate text</button></form></section>' +
      '<section class="panel"><h2>3. Completed job</h2><p class="muted">Create a fictional completed job and request a review.</p>' +
      jobForm(true) + '</section>' +
      '<section class="panel"><h2>4. Follow-up reminder</h2><p class="muted">Make pending review reminders due now to test the reminder process. Each request receives at most one reminder per channel.</p>' +
      '<form data-simulate="reminders"><button class="btn outline">Run review reminders</button></form>' +
      '<h3>Open a rating page</h3><div id="sim-links">' + simulationLinks() + "</div></section></div>";
  }
  function simulationLinks() {
    const jobs = state.jobs.filter(j => j.status === "completed" && !j.rating).slice(0, 5);
    return jobs.length ? '<ul class="simple-list">' + jobs.map(j =>
      '<li><a class="text-link" href="/r/' + e(j.token) + '" target="_blank" rel="noopener">' +
      e(j.name) + " — " + e(j.service) + "</a></li>").join("") + "</ul>" : '<p class="muted">No unrated jobs.</p>';
  }

  function jobForm(simulated = false) {
    return '<form class="stack" id="' + (simulated ? "sim-job" : "job-form") + '" data-job-form>' +
      '<label>Customer name<input name="name" required maxlength="120" value="' + (simulated ? "Taylor Demo" : "") + '"></label>' +
      '<div class="form-grid"><label>Phone<input name="phone" type="tel" value="' + (simulated ? "555-555-0181" : "") + '"></label>' +
      '<label>Email<input name="email" type="email" value="' + (simulated ? "taylor@example.com" : "") + '"></label></div>' +
      '<label>Service<input name="service" maxlength="120" placeholder="Air conditioning repair" value="' + (simulated ? "Air conditioning repair" : "") + '"></label>' +
      '<label>Send review request by<select name="channel">' + channelOptions(state.config.reviewChannel) + "</select></label>" +
      (simulated ? '<input type="hidden" name="status" value="completed">' :
        '<label>Job status<select name="status"><option value="completed">Completed — request a review</option><option value="open">Open — complete later</option></select></label>') +
      '<label class="check"><input type="checkbox" name="sms_consent"' + (simulated ? " checked" : "") + '> Customer agreed to receive text messages</label>' +
      '<label class="check"><input type="checkbox" name="email_consent"' + (simulated ? " checked" : "") + '> Customer agreed to receive review emails</label>' +
      '<button class="btn primary" type="submit">' + (simulated ? "Complete job & request review" : "Save job") + "</button></form>";
  }

  function openDialog(job = null) {
    $("#dialog-content").innerHTML = '<div class="detail-head"><h2 id="dialog-title">' +
      (job ? "Complete job" : "Add a job") + '</h2><button class="close" data-action="close" aria-label="Close">×</button></div>' +
      (job ? '<p><strong>' + e(job.name) + "</strong><br>" + e(job.service) + "</p>" +
        '<form class="stack" id="complete-form" data-id="' + e(job.id) + '"><label>Send review request by<select name="channel">' +
        channelOptions(job.channel) + '</select></label><label class="check"><input type="checkbox" name="sms_consent"' +
        (job.smsConsent ? " checked" : "") + '> Customer agreed to receive text messages</label>' +
        '<label class="check"><input type="checkbox" name="email_consent"' + (job.emailConsent ? " checked" : "") +
        '> Customer agreed to receive review emails</label><button class="btn primary">Mark complete &amp; request review</button></form>' :
        jobForm(false));
    dialog.showModal();
  }

  function settingsView() {
    const p = state.preferences;
    return heading() + '<div class="two-col"><section class="panel"><h2>Business preferences</h2><p class="muted">These settings are saved for this business and override the initial configuration.</p>' +
      '<form id="settings-form" class="stack"><label>Average job value ($)<input type="number" name="averageJobValue" min="0" max="1000000" step="1" required value="' + e(p.averageJobValue) + '"></label>' +
      '<label>Estimated percentage of recovered callers who book (%)<input type="number" name="estimatedConversionPercent" min="0" max="100" step="1" required value="' + e(p.estimatedConversionPercent) + '"></label>' +
      '<label>Send one review reminder after (days)<input type="number" name="reviewReminderDays" min="0" max="60" step="1" required value="' + e(p.reviewReminderDays) + '"><small class="muted">Set to 0 to disable reminders.</small></label>' +
      '<label class="check"><input type="checkbox" name="quietEnabled"' + (p.quietEnabled ? " checked" : "") + "> Enable quiet hours</label>" +
      '<div class="form-grid"><label>Quiet hours start<input type="time" name="quietStart" required value="' + e(p.quietStart) + '"></label>' +
      '<label>Quiet hours end<input type="time" name="quietEnd" required value="' + e(p.quietEnd) + '"></label></div>' +
      '<p class="muted">Time zone: ' + e(state.config.timezone) + '. Owner notifications are sent immediately.</p>' +
      '<div class="button-row"><button class="btn primary">Save settings</button><button type="button" class="btn outline" data-action="reset-settings">Restore defaults</button></div></form></section>' +
      '<section class="panel"><h2>Opt-outs</h2><p class="muted">Record an opt-out when a customer asks by phone or email.</p>' +
      '<form class="stack" id="suppress-form"><label>Channel<select name="channel"><option value="sms">Text message</option><option value="email">Email</option></select></label>' +
      '<label>Phone number or email<input name="value" required></label><button class="btn outline">Add opt-out</button></form>' +
      '<ul class="simple-list">' + (state.suppressions.length ? state.suppressions.map(s =>
        "<li><strong>" + e(s.channel === "sms" ? phone(s.value) : s.value) + '</strong><small class="block muted">' +
        e(s.channel === "sms" ? "SMS" : "Email") + " · " + e(s.reason) + "</small></li>").join("") :
        '<li class="muted">No opt-outs recorded.</li>') + "</ul></section></div>";
  }

  let mobileThread = false;
  function render() {
    if (!state) return;
    let p = page();
    if (p === "simulator" && state.config.mode !== "demo") { location.hash = "#overview"; return; }
    document.querySelectorAll("[data-nav]").forEach(a => {
      const active = a.dataset.nav === p;
      a.classList.toggle("active", active);
      if (active) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    const demo = state.config.mode === "demo";
    $("#sim-nav").hidden = !demo;
    $("#side-mode").textContent = demo ? "Demo mode" : "Live mode";
    const banner = $("#mode-banner");
    banner.hidden = false;
    banner.className = "mode-banner" + (demo ? "" : " live");
    banner.innerHTML = demo ? "Demo mode — fictional data; no real texts or emails are sent. " +
      (state.config.condition.scenario !== "auto" ? "Simulated time: " + e({
        open: "business hours", "after-hours": "after hours", quiet: "quiet hours",
      }[state.config.condition.scenario]) + "." : "") :
      "Live mode — messages are sent through your configured providers.";
    const unread = state.threads.reduce((n, t) => n + t.unread, 0);
    $("#nav-count").hidden = !unread;
    $("#nav-count").textContent = unread;
    $("#updated").textContent = "Updated " + fmtTime(new Date().toISOString());
    $("#failure").innerHTML = state.stats.failed ?
      '<div class="failure-banner">' + state.stats.failed + ' message(s) failed. <a href="#activity">Review message activity</a></div>' : "";
    const renderers = { overview, conversations, reviews, activity, simulator, settings: settingsView };
    view.innerHTML = renderers[p]();
    const chat = $("#chat-messages");
    if (chat) chat.scrollTop = chat.scrollHeight;
    editDirty = false;
  }

  async function submit(form) {
    const f = new FormData(form);
    const values = Object.fromEntries(f);
    if (form.id === "reply-form") {
      const r = await api("/api/threads/" + selected + "/reply", { body: values.body });
      draft = "";
      if (r.status === "failed") toast(r.error || "Message failed.", true);
      else toast(r.status === "queued" ? "Message queued until quiet hours end." :
        r.status === "simulated" ? "Simulated reply saved to the conversation." :
        r.status === "sent" ? "Text message sent." : "Message " + r.status + ".");
    } else if (form.hasAttribute("data-job-form")) {
      const body = { ...values, sms_consent: f.has("sms_consent"), email_consent: f.has("email_consent") };
      await api("/api/jobs", body);
      if (dialog.open) dialog.close();
      toast(body.status === "open" ? "Job added." : "Job completed. Check its review request status.");
    } else if (form.id === "complete-form") {
      await api("/api/jobs/" + form.dataset.id + "/complete", {
        channel: values.channel, sms_consent: f.has("sms_consent"), email_consent: f.has("email_consent"),
      });
      dialog.close();
      toast("Job completed. Check its review request status.");
    } else if (form.id === "import-form") {
      const r = await api("/api/jobs/import", { csv: values.csv, preview: true });
      importPreview = values.csv;
      $("#import-preview").innerHTML = '<div class="import-preview"><p><strong>' +
        r.rows.filter(x => !x.duplicate).length + " new jobs</strong> · " + r.duplicates + " duplicates skipped · " +
        r.errors.length + " errors</p>" +
        (r.errors.length ? '<ul class="error">' + r.errors.map(x => "<li>Row " + x.row + ": " + e(x.error) + "</li>").join("") + "</ul>" : "") +
        '<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Channel</th><th>Consent</th><th>Import</th></tr></thead><tbody>' +
        r.rows.map(x => "<tr><td>" + e(x.name) + "</td><td>" + e(x.channel) + "</td><td>" +
          e([x.smsConsent ? "SMS" : "", x.emailConsent ? "Email" : ""].filter(Boolean).join(", ") || "None") +
          "</td><td>" + (x.duplicate ? "Duplicate" : "New") + "</td></tr>").join("") +
        "</tbody></table></div>" +
        '<button class="btn primary spaced-top" id="confirm-import"' +
        (r.errors.length || !r.rows.some(x => !x.duplicate) ? " disabled" : "") + ">Import jobs &amp; send review requests</button></div>";
      return;
    } else if (form.matches("[data-simulate], #scenario-form")) {
      const action = form.id === "scenario-form" ? "scenario" : form.dataset.simulate;
      const r = await api("/api/simulate", { ...values, action });
      toast(action === "call" ? "Call simulated: " + (r.call.status === "answered" ? "answered." : "missed.") :
        action === "sms" ? "Customer text simulated." :
        action === "reminders" ? "Reminder check finished." : "Simulation time updated.");
    } else if (form.id === "settings-form") {
      await api("/api/preferences", {
        averageJobValue: Number(values.averageJobValue),
        estimatedConversionPercent: Number(values.estimatedConversionPercent),
        reviewReminderDays: Number(values.reviewReminderDays),
        quietEnabled: f.has("quietEnabled"), quietStart: values.quietStart, quietEnd: values.quietEnd,
      });
      toast("Settings saved.");
    } else if (form.id === "suppress-form") {
      await api("/api/suppressions", values);
      toast("Opt-out saved.");
    }
    await load();
    render();
  }

  document.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    const form = event.target;
    const button = event.submitter || form.querySelector('button[type="submit"],button:not([type])');
    if (button) button.disabled = true;
    try { await submit(form); }
    catch (err) { toast(err.message, true); }
    finally {
      busy = false;
      if (button && button.isConnected) button.disabled = false;
    }
  });

  document.addEventListener("click", async (event) => {
    const thread = event.target.closest("[data-thread]");
    if (thread) {
      if (selected !== thread.dataset.thread) draft = "";
      selected = thread.dataset.thread;
      mobileThread = true;
      try {
        if (threadById(selected)?.unread) {
          await api("/api/threads/" + selected + "/read", {});
          await load();
        }
        if (page() !== "conversations") location.hash = "#conversations";
        else render();
      } catch (err) { toast(err.message, true); }
      return;
    }
    const b = event.target.closest("[data-action],#confirm-import");
    if (!b) return;
    try {
      const action = b.dataset.action, id = b.dataset.id;
      if (b.id === "confirm-import") {
        b.disabled = true;
        const r = await api("/api/jobs/import", { csv: importPreview, preview: false });
        await load(); render();
        toast("Imported " + r.imported + " jobs; skipped " + r.duplicates + " duplicates.");
        return;
      }
      if (action === "close") { dialog.close(); return; }
      if (action === "back") { mobileThread = false; render(); return; }
      if (action === "new-job") { openDialog(); return; }
      if (action === "complete") { openDialog(state.jobs.find(j => j.id === id)); return; }
      if (action === "logout") {
        await api("/api/logout", {});
        location.href = "/login";
        return;
      }
      if (action === "recover") await api("/api/calls/" + encodeURIComponent(id) + "/recover", {});
      else if (action === "resolve") await api("/api/jobs/" + id + "/resolve", {});
      else if (action === "retry") await api("/api/messages/" + id + "/retry", {});
      else if (action === "optout") {
        if (!confirm("Stop sending text messages to this customer?")) return;
        await api("/api/suppressions", { channel: "sms", value: threadById(id).phone });
      } else if (action === "reset-settings") await api("/api/preferences", { reset: true });
      else return;
      await load(); render();
      toast("Saved.");
    } catch (err) {
      b.disabled = false;
      toast(err.message, true);
    }
  });

  document.addEventListener("input", (event) => {
    const t = event.target;
    if (t.id === "reply") draft = t.value;
    else if (t.id === "thread-search") {
      search = t.value;
      $("#thread-list").innerHTML = threadList();
    } else editDirty = true;
    if (t.matches('#import-form [name="csv"]')) {
      importPreview = "";
      $("#import-preview").innerHTML = "";
    }
  });
  document.addEventListener("change", async (event) => {
    const t = event.target;
    try {
      if (t.id === "period") {
        period = t.value;
        await load(); render();
      }
      if (t.id === "csv-file" && t.files[0]) {
        if (t.files[0].size > 400 * 1024) throw new Error("CSV file must be smaller than 400 KB.");
        $("#import-form [name=csv]").value = await t.files[0].text();
        $("#import-preview").innerHTML = "";
        editDirty = true;
      }
    } catch (err) { toast(err.message, true); }
  });

  window.addEventListener("hashchange", async () => {
    try {
      mobileThread = page() === "conversations" ? mobileThread : false;
      await load();
      render();
      window.scrollTo(0, 0);
    } catch (err) { toast(err.message, true); }
  });

  setInterval(async () => {
    if (busy || dialog.open || document.hidden || !state) return;
    const p = page();
    if (!["overview", "conversations", "activity"].includes(p)) return;
    if (p === "conversations" && (draft || document.activeElement?.matches("input,textarea,select"))) return;
    try {
      const before = JSON.stringify(state);
      await load();
      if (!busy && page() === p && !(p === "conversations" && draft) && before !== JSON.stringify(state)) render();
    } catch {}
  }, 8000);

  load().then(render).catch(err => {
    view.innerHTML = '<div class="failure-banner">' + e(err.message) + "</div>";
  });
})();
