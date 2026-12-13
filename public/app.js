/* Launchpad Survival dashboard — no framework, fetch() only.
 * Design specs: helper-02b (layout/visual system) + helper-02c (charts,
 * interactions, features, states). Data-driven: every number renders from
 * the JSON served by /api/results, /api/cohorts, /api/sample, or the inline
 * bootstrap payload (the labeled pilot sample) when the fetch fails.
 * The pilot sample is the fallback dataset — its label is rendered wherever
 * its numbers appear. No headline number is hardcoded.
 */
(function () {
  "use strict";

  var NAMES = {
    "pump-fun": "Pump.fun",
    "raydium-launchlab": "Raydium Launchlab",
    "meteora-dbc": "Meteora DBC",
    "boop-fun": "Boop.fun"
  };
  var SHORT = { "pump-fun": "PUMP", "raydium-launchlab": "RAY", "meteora-dbc": "MET", "boop-fun": "BOOP" };
  /* Fixed order per spec 02c §1.1 — bars never jump between renders. */
  var ORDER = ["pump-fun", "raydium-launchlab", "meteora-dbc", "boop-fun"];
  var WEEKS = [
    { code: "oct05", cohort: "2026-10-05", label: "Oct 5", live: false },
    { code: "oct12", cohort: "2026-10-12", label: "Oct 12", live: false },
    { code: "oct19", cohort: "2026-10-19", label: "Oct 19", live: false },
    { code: "oct26", cohort: "2026-10-26", label: "Oct 26", live: false },
    { code: "nov30", cohort: "2026-11-30", label: "Nov 30", live: true },
    { code: "dec07", cohort: "2026-12-07", label: "Dec 7", live: true },
    { code: "dec14", cohort: "2026-12-14", label: "Dec 14", live: true }
  ];
  var WEEK_BY_COHORT = {};
  WEEKS.forEach(function (w) { WEEK_BY_COHORT[w.cohort] = w; });
  var THRESHOLDS = [500, 1000, 5000];
  var PAD_CODES = { all: "all", pump: "pump-fun", ray: "raydium-launchlab", met: "meteora-dbc", boop: "boop-fun" };
  var PAD_CODES_REV = { "all": "all", "pump-fun": "pump", "raydium-launchlab": "ray", "meteora-dbc": "met", "boop-fun": "boop" };

  var state = {
    pad: "all", cohort: "all", day: 30, threshold: 1000,
    docs: {}, isPilot: false, cached: false, pilotCohort: null,
    loaded: false, firstPaint: true, sort: { key: "rate", dir: -1 }
  };

  /* ---------- DOM ---------- */
  function $(id) { return document.getElementById(id); }
  var els = {};
  ["state-sentence", "cached-dot", "cohort-chips", "threshold-chips", "pad-select",
   "hero", "cards", "cards-side", "bars-11", "chart-11", "detail-11",
   "wall", "detail-wall", "panels-12", "chart-12", "detail-12",
   "dumbbell-13", "chart-13", "chart-13-side", "detail-13", "split-14",
   "nomatch", "nomatch-text", "clear-filters", "cohort-table", "table-note",
   "empty-state", "fetched"].forEach(function (id) { els[id] = $(id); });
  var tableBody = document.querySelector("#cohort-table tbody");

  /* ---------- helpers ---------- */
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function wilson(k, n) {
    if (!n) return null;
    var z = 1.96, p = k / n;
    var denom = 1 + z * z / n;
    var centre = (p + z * z / (2 * n)) / denom;
    var half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom;
    return [Math.max(0, centre - half), Math.min(1, centre + half)];
  }
  function pct(x) { return x === null || x === undefined ? "—" : (x * 100).toFixed(1) + "%"; }
  function money(t) { return "$" + Number(t).toLocaleString("en-US"); }
  function fetchTimeout(url, ms) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    return fetch(url, { signal: ctrl.signal }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).catch(function (e) { clearTimeout(timer); throw e; });
  }
  function loadDoc(cohort, day) {
    return fetchTimeout("/api/results?cohort=" + encodeURIComponent(cohort) +
      "&day=" + day, 1200).catch(function () { return null; });
  }

  /* ---------- URL hash state (#p=..&c=..&d=..&t=..) ---------- */
  function readHash() {
    var h = location.hash.replace(/^#/, "");
    if (!h) return;
    h.split("&").forEach(function (kv) {
      var parts = kv.split("=");
      if (parts.length !== 2) return;
      var k = parts[0], v = decodeURIComponent(parts[1]);
      if (k === "p" && PAD_CODES[v]) state.pad = PAD_CODES[v];
      if (k === "c" && (v === "all" || v === "pilot" || WEEKS.some(function (w) { return w.code === v; }))) state.cohort = v;
      if (k === "d" && (v === "7" || v === "30")) state.day = parseInt(v, 10);
      if (k === "t" && THRESHOLDS.indexOf(parseInt(v, 10)) !== -1) state.threshold = parseInt(v, 10);
    });
  }
  function writeHash() {
    var h = "#p=" + PAD_CODES_REV[state.pad] + "&c=" + state.cohort +
      "&d=" + state.day + "&t=" + state.threshold;
    try { history.replaceState(null, "", h); } catch (e) { /* non-fatal */ }
  }

  /* ---------- data access ---------- */
  /* Chip codes ("oct05") are not cohort dates ("2026-10-05"); map them
     before using state.cohort as a key into state.docs or isLiveCohort. */
  function cohortDate(code) {
    if (!code || code === "all" || code === "pilot") return code;
    var w = null;
    WEEKS.forEach(function (x) { if (x.code === code) w = x; });
    return w ? w.cohort : code;
  }
  function selectedCohorts() {
    if (state.isPilot) return state.pilotCohort ? [state.pilotCohort] : [];
    if (state.cohort === "all") {
      return WEEKS.map(function (w) { return w.cohort; })
        .filter(function (c) { return state.docs[c]; });
    }
    return [cohortDate(state.cohort)];
  }
  function isLiveCohort(cohort) {
    var w = WEEK_BY_COHORT[cohort];
    return w ? w.live : cohort >= "2026-12-01";
  }
  function cohortLabel(code) {
    if (code === "all") return "All cohorts";
    if (code === "pilot") return "Pilot";
    var w = null;
    WEEKS.forEach(function (x) { if (x.code === code) w = x; });
    return w ? w.label + " 2026" : code;
  }
  /* Aggregate one launchpad across the selected cohorts at one day. */
  function padSummary(dex, day) {
    var s = { n: 0, missing: 0, censored: 0, hasDoc: false, docMissing: false, censoredDay: false };
    var k = { 500: 0, 1000: 0, 5000: 0 };
    var measured = { 500: true, 1000: true, 5000: true };
    var anyMeasured = { 500: false, 1000: false, 5000: false };
    selectedCohorts().forEach(function (c) {
      var doc = (state.docs[c] || {})[day];
      if (!doc) { s.docMissing = true; return; }
      s.hasDoc = true;
      if (doc.status === "censored") s.censoredDay = true;
      var p = (doc.per_launchpad || {})[dex];
      if (!p) return;
      s.n += p.n || 0;
      s.missing += p.missing || 0;
      s.censored += p.censored || 0;
      THRESHOLDS.forEach(function (t) {
        var kv = p["survived_" + t];
        if (kv === null || kv === undefined) { measured[t] = false; }
        else { k[t] += kv; anyMeasured[t] = true; }
      });
    });
    THRESHOLDS.forEach(function (t) {
      if (!measured[t] && !anyMeasured[t]) s["k" + t] = null;
      else s["k" + t] = k[t];
      s["measured" + t] = measured[t] && anyMeasured[t];
    });
    return s;
  }
  function rateOf(s, t) {
    if (!s.n || s["k" + t] === null || s["k" + t] === undefined) return null;
    return s["k" + t] / s.n;
  }
  /* Wilson CI; suppressed when n < 30 (a 0/12 result is not a rate). */
  function ciOf(s, t) {
    if (!s.n || s.n < 30) return null;
    var k = s["k" + t];
    if (k === null || k === undefined) return null;
    return wilson(k, s.n);
  }
  function isCensored() {
    if (state.day !== 30) return false;
    /* Censored only when NO selected cohort has a day-30 doc AND at least
       one selected cohort is live/censored. A matured cohort (e.g. Oct 5)
       must not be hidden by an immature one (e.g. Nov 30 / Dec 7). */
    var anyDoc = false, anyCensored = false;
    selectedCohorts().forEach(function (c) {
      var doc = (state.docs[c] || {})[30];
      if (doc) {
        anyDoc = true;
        if (doc.status === "censored") anyCensored = true;
      } else if (isLiveCohort(c)) {
        anyCensored = true;
      }
    });
    return !anyDoc && anyCensored;
  }
  function padsInScope() {
    return state.pad === "all" ? ORDER.slice() : [state.pad];
  }
  function isBoop() { return state.pad === "boop-fun"; }
  function isNoMatch() {
    if (state.isPilot || state.cohort === "all" || state.cohort === "pilot") return false;
    if (isBoop()) return false;
    var c = cohortDate(state.cohort);
    if (isLiveCohort(c) && state.day === 30) return false; /* censored, not no-match */
    var docs = state.docs[c] || {};
    return !docs[7] && !docs[30];
  }
  function latestGeneratedAt() {
    var latest = null;
    Object.keys(state.docs).forEach(function (c) {
      [7, 30].forEach(function (d) {
        var doc = state.docs[c][d];
        if (doc && doc.generated_at && (!latest || doc.generated_at > latest)) latest = doc.generated_at;
      });
    });
    return latest;
  }

  /* ---------- controls ---------- */
  function buildChips() {
    var wrap = els["cohort-chips"];
    wrap.innerHTML = "";
    var items = [{ code: "all", label: "All", mark: null }];
    if (state.isPilot) {
      items.push({ code: "pilot", label: "Pilot", mark: null });
    } else {
      WEEKS.forEach(function (w) {
        items.push({ code: w.code, label: w.label, mark: w.live ? "live" : "matured" });
      });
    }
    items.forEach(function (it, i) {
      var b = document.createElement("button");
      b.type = "button";
      b.setAttribute("data-cohort", it.code);
      b.setAttribute("role", "button");
      b.tabIndex = (state.cohort === it.code || (i === 0 && state.cohort !== it.code && !items.some(function (x) { return x.code === state.cohort; }))) ? 0 : -1;
      if (it.mark) {
        var m = document.createElement("span");
        m.className = "mark " + it.mark;
        m.setAttribute("aria-hidden", "true");
        b.appendChild(m);
      }
      b.appendChild(document.createTextNode(it.label));
      if (state.cohort === it.code) b.classList.add("active");
      b.addEventListener("click", function () {
        state.cohort = it.code;
        syncControls();
        renderAll();
        writeHash();
      });
      wrap.appendChild(b);
    });
    /* Roving tabindex: arrows move focus, Enter/Space selects (native click). */
    wrap.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      var btns = Array.prototype.slice.call(wrap.querySelectorAll("button"));
      var idx = btns.indexOf(document.activeElement);
      if (idx === -1) return;
      e.preventDefault();
      var next = (idx + (e.key === "ArrowRight" ? 1 : -1) + btns.length) % btns.length;
      btns.forEach(function (b) { b.tabIndex = -1; });
      btns[next].tabIndex = 0;
      btns[next].focus();
    });
  }
  function syncControls() {
    document.querySelectorAll(".seg button").forEach(function (b) {
      b.classList.toggle("active", parseInt(b.getAttribute("data-day"), 10) === state.day);
    });
    document.querySelectorAll("#threshold-chips button").forEach(function (b) {
      b.classList.toggle("active", parseInt(b.getAttribute("data-threshold"), 10) === state.threshold);
    });
    els["pad-select"].value = state.pad;
    els["cohort-chips"].querySelectorAll("button").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-cohort") === state.cohort);
      b.tabIndex = b.classList.contains("active") ? 0 : -1;
    });
    var day30Btn = document.querySelector('.seg button[data-day="30"]');
    if (day30Btn) day30Btn.classList.toggle("censored", isCensored());
  }
  function bindControls() {
    document.querySelectorAll(".seg button").forEach(function (b) {
      b.addEventListener("click", function () {
        state.day = parseInt(b.getAttribute("data-day"), 10);
        syncControls(); renderAll(); writeHash();
      });
    });
    document.querySelectorAll("#threshold-chips button").forEach(function (b) {
      b.addEventListener("click", function () {
        state.threshold = parseInt(b.getAttribute("data-threshold"), 10);
        syncControls(); renderAll(); writeHash();
      });
    });
    els["pad-select"].addEventListener("change", function () {
      state.pad = els["pad-select"].value;
      syncControls(); renderAll(); writeHash();
    });
    els["clear-filters"].addEventListener("click", function () {
      state.threshold = 1000;
      state.pad = "all";
      syncControls(); renderAll(); writeHash();
    });
    /* Sortable table headers. */
    document.querySelectorAll("#cohort-table th.sortable").forEach(function (th) {
      th.addEventListener("click", function () {
        var key = th.getAttribute("data-sort");
        if (state.sort.key === key) state.sort.dir = -state.sort.dir;
        else state.sort = { key: key, dir: -1 };
        renderTable();
      });
    });
    /* Cross-highlight: hovering a bar/dot/column dims the other launchpads
       in the other charts and highlights that pad's table row. */
    document.addEventListener("mouseover", function (e) {
      var t = e.target.closest ? e.target.closest("[data-pad]") : null;
      setHighlight(t ? t.getAttribute("data-pad") : null);
    });
    document.addEventListener("mouseout", function (e) {
      if (e.target.closest && e.target.closest("[data-pad]")) setHighlight(null);
    });
    document.addEventListener("focusin", function (e) {
      var t = e.target.closest ? e.target.closest("[data-pad]") : null;
      if (t) setHighlight(t.getAttribute("data-pad"));
    });
    document.addEventListener("focusout", function () { setHighlight(null); });
    /* Detail strip: tapping a bar, dot, or column writes its line. */
    document.addEventListener("click", function (e) {
      var t = e.target.closest ? e.target.closest("[data-detail]") : null;
      if (!t) return;
      var target = document.getElementById(t.getAttribute("data-detail-target"));
      if (target) target.textContent = t.getAttribute("data-detail");
    });
  }
  function setHighlight(pad) {
    document.querySelectorAll("[data-pad]").forEach(function (el) {
      if (el.closest(".cards, #bars-11, #panels-12, #dumbbell-13, #wall")) {
        el.classList.toggle("dimmed", !!pad && el.getAttribute("data-pad") !== pad);
      }
    });
    tableBody.querySelectorAll("tr[data-pad]").forEach(function (tr) {
      tr.classList.toggle("hl", !!pad && tr.getAttribute("data-pad") === pad);
      tr.classList.toggle("dimmed", !!pad && tr.getAttribute("data-pad") !== pad);
    });
  }

  /* ---------- correction: retrospective data is survivors-only ---------- */
  /* The megafilter is a live index: dead pools vanish from it. Oct 2026
   * "cohort" numbers are the share of STILL-INDEXED pools passing the rule,
   * NOT cohort survival. The honest day-30 headline is an upper bound:
   * indexed fraction x pass rate among indexed (order ~0.1%).
   * See ../DECAY.md. The decay seed below is the parent-measured data
   * (4 Dec 2026) for the decay chart; it is a labeled data payload, not a
   * headline — every headline is still computed from loaded data + seed. */
  var RETRO_LABEL = "share of still-indexed pools passing the rule (survivors-only — denominator is not launches)";
  var _decaySeed = null;
  function decaySeed() {
    if (_decaySeed) return _decaySeed;
    try { _decaySeed = JSON.parse(document.getElementById("decay-seed").textContent); }
    catch (e) { _decaySeed = null; }
    return _decaySeed;
  }
  function hasRetrospective() {
    if (state.isPilot) return true;
    return selectedCohorts().some(function (c) { return !isLiveCohort(c); });
  }
  function hasForwardDocs() {
    return Object.keys(state.docs).some(function (c) { return isLiveCohort(c); });
  }
  /* Upper bound on day-30 cohort survival, per the DECAY.md formula:
   * bound = sum(still_indexed_pad x pass_rate_pad) / sum(launched_pad),
   * evaluated at the selected threshold from the loaded day-30 docs. */
  function upperBound() {
    var seed = decaySeed();
    if (!seed) return null;
    var snap = seed.snapshot_oct05_12 || {};
    var weeks = selectedCohorts().filter(function (c) {
      return !isLiveCohort(c) && (state.docs[c] || {})[30];
    }).length || 1;
    var launched = 0, passing = 0, indexed = 0;
    var perPad = [];
    padsInScope().forEach(function (dex) {
      var s = snap[dex];
      if (!s || !s.launched) return;
      var sum = padSummary(dex, 30);
      var rate = rateOf(sum, state.threshold);
      if (rate === null) return;
      launched += s.launched * weeks;
      indexed += (s.still_indexed || 0) * weeks;
      var contrib = (s.still_indexed || 0) * weeks * rate;
      passing += contrib;
      perPad.push({ dex: dex, frac: (s.still_indexed || 0) / s.launched, rate: rate, contrib: contrib, launched: s.launched * weeks });
    });
    if (!launched) return null;
    return { bound: passing / launched, launched: launched, indexed: indexed, passing: passing, perPad: perPad, weeks: weeks };
  }
  function heroMode() {
    if (state.isPilot) return "pilot";
    var day = state.day;
    var hasDay = selectedCohorts().some(function (c) { return (state.docs[c] || {})[day]; });
    if (day === 30 && hasRetrospective() && selectedCohorts().some(function (c) { return (state.docs[c] || {})[30]; })) return "upper-bound";
    if (!hasDay) return "nodata";
    return "cohort";
  }
  function fmtBound(b) {
    if (b === null || b === undefined) return "—";
    var pc = b * 100;
    if (pc <= 0) return "≤ ~0%";
    if (pc < 0.01) return "≤ ~0.01%";
    if (pc < 0.1) return "≤ ~" + pc.toFixed(2) + "%";
    return "≤ ~" + pc.toFixed(1) + "%";
  }

  /* ---------- render: masthead ---------- */
  function renderMasthead() {
    var padName = state.pad === "all" ? "All launchpads" : NAMES[state.pad];
    var n = 0;
    padsInScope().forEach(function (dex) { n += padSummary(dex, state.day).n; });
    var sentence = padName + " · " + cohortLabel(state.cohort) + " · Day " + state.day +
      " · ≥" + money(state.threshold) + " · n=" + n.toLocaleString("en-US");
    if (isCensored()) sentence += " · censored";
    if (state.isPilot) sentence += " · PILOT SAMPLE";
    els["state-sentence"].textContent = sentence;
    els["cached-dot"].classList.toggle("hidden", !state.cached);
    var day30Btn = document.querySelector('.seg button[data-day="30"]');
    if (day30Btn) day30Btn.classList.toggle("censored", isCensored());
  }

  /* ---------- render: hero ---------- */
  function heroStats(day) {
    var n = 0, k = 0, measured = false;
    padsInScope().forEach(function (dex) {
      var s = padSummary(dex, day);
      n += s.n;
      if (s["k" + state.threshold] !== null && s["k" + state.threshold] !== undefined) {
        k += s["k" + state.threshold];
        measured = true;
      }
    });
    return { n: n, k: measured ? k : null };
  }
  function renderHero() {
    var mode = heroMode();
    var hero = els.hero;
    hero.setAttribute("aria-busy", "false");
    var html = "";
    if (mode === "upper-bound") {
      var ub = upperBound();
      var t = state.threshold;
      var breakdown = ub ? ub.perPad.map(function (p) {
        return NAMES[p.dex] + " " + (p.frac * 100).toFixed(2) + "% indexed × " + pct(p.rate) +
          " pass ≈ " + (p.frac * p.rate * 100).toFixed(2) + "%";
      }).join(" · ") : "";
      html += '<div class="hero-grid"><div>' +
        '<p class="eyebrow">Day-30 upper bound · Oct 2026 cohorts · n indexed = ' + (ub ? ub.indexed.toLocaleString("en-US") : "—") + '</p>' +
        '<p class="hero-number">' + fmtBound(ub ? ub.bound : null) + '</p>' +
        '<p class="hero-claim">of Oct 5–12 launches could still hold ≥ ' + money(t) +
        ' reserve and any 24h volume at day 30. An upper bound, not a measured rate: ' +
        'only ~0.1–0.4% of launches are still indexed at that age, and the pass rate is measured on those survivors only.</p>' +
        '<div class="rule-chips"><span>RESERVE ≥ ' + money(t) + '</span><span>24H VOLUME &gt; $0</span><span>UPPER BOUND = INDEXED FRACTION × PASS RATE</span></div>' +
        '</div><div class="funnel"><h3>Where the cohort goes</h3>' +
        funnelBar("Launched (" + ub.weeks + " Oct week" + (ub.weeks > 1 ? "s" : "") + ")", ub ? ub.launched : 0, ub ? ub.launched : 1, "track-full", fmtNum(ub ? ub.launched : 0)) +
        funnelBar("Still indexed at day 30", ub ? ub.indexed : 0, ub ? ub.launched : 1, "", fmtNum(ub ? ub.indexed : 0) + " (" + (ub && ub.launched ? (ub.indexed / ub.launched * 100).toFixed(2) : "—") + "%)") +
        funnelBar("Passing the rule (bound)", ub ? ub.passing : 0, ub ? ub.launched : 1, "", "≤ " + fmtNum(ub ? Math.round(ub.passing) : 0)) +
        '</div></div>' +
        '<p class="warn-callout">Working: ' + esc(breakdown) +
        '. True day-30 survival cannot exceed this bound and is likely lower — the index had already shed ~99.7% of launches before collection. Measured 4 Dec 2026; see the decay curve below and Method &amp; caveats.</p>';
    } else if (mode === "pilot") {
      var s30 = heroStats(30);
      var s7 = heroStats(7);
      html += '<div class="hero-grid"><div>' +
        '<p class="eyebrow">Pilot cohort · n = ' + s30.n + ' per launchpad</p>' +
        '<p class="hero-number">' + (s30.k === null ? "—" : s30.k) + ' <span class="of-n">of ' + s30.n + '</span></p>' +
        '<p class="hero-claim">Pump.fun tokens still holding ≥ ' + money(state.threshold) +
        ' reserve and any 24h volume, 30 days after launch — among pools still listed in the live index.</p>' +
        '<div class="rule-chips"><span>RESERVE ≥ ' + money(state.threshold) + '</span><span>24H VOLUME &gt; $0</span><span>WILSON 95% CI</span></div>' +
        '</div><div class="funnel"><h3>Where the pilot sample goes</h3>' +
        funnelBar("Sampled (page-1)", s30.n, Math.max(s30.n, 1), "track-full", String(s30.n)) +
        funnelBar("Alive @ D7", s7.k === null ? 0 : s7.k, Math.max(s30.n, 1), "d7", s7.k === null ? "not measured" : String(s7.k)) +
        funnelBar("Alive @ D30", s30.k === null ? 0 : s30.k, Math.max(s30.n, 1), "", s30.k === null ? "—" : String(s30.k)) +
        '</div></div>' +
        '<p class="warn-callout">Small pilot. Confidence intervals are wide; treat as directional, not conclusive. ' +
        'The pilot is a page-1 sample of pools still listed — ' + RETRO_LABEL + '.</p>';
    } else if (mode === "nodata") {
      html += '<div class="hero-grid"><div>' +
        '<p class="eyebrow">' + esc(cohortLabel(state.cohort)) + ' · Day ' + state.day + '</p>' +
        '<p class="hero-number"><span class="dash">—</span></p>' +
        '<p class="hero-claim">' + (state.day === 7
          ? 'No day-7 read for October cohorts — the live index had already decayed by the time collection started. Day-7 survival is only measurable on forward cohorts; see “Forward cohorts” below.'
          : 'No day-' + state.day + ' results for this slice yet. Run the collector, then the checker.') + '</p>' +
        '<div class="rule-chips"><span>RESERVE ≥ ' + money(state.threshold) + '</span><span>24H VOLUME &gt; $0</span><span>WILSON 95% CI</span></div>' +
        '</div><div class="funnel"><h3>Where the cohort goes</h3>' +
        funnelBar("Launched", 0, 1, "track-full", "—") +
        funnelBar("Alive @ D7", 0, 1, "d7", "—") +
        funnelBar("Alive @ D30", 0, 1, "", "—") +
        '</div></div>';
    } else {
      /* Real forward-cohort survival. */
      var d7 = heroStats(7), d30 = heroStats(30);
      var cur = state.day === 7 ? d7 : d30;
      var padName = state.pad === "all" ? "Solana launchpad tokens" : NAMES[state.pad] + " tokens";
      html += '<div class="hero-grid"><div>' +
        '<p class="eyebrow">' + esc(cohortLabel(state.cohort)) + ' · n = ' + cur.n.toLocaleString("en-US") + '</p>' +
        '<p class="hero-number">' + (cur.k === null ? "—" : cur.k) + ' <span class="of-n">of ' + cur.n.toLocaleString("en-US") + '</span></p>' +
        '<p class="hero-claim">' + esc(padName) + ' still holding ≥ ' + money(state.threshold) +
        ' reserve and any 24h volume, ' + state.day + ' days after launch. Forward cohort — snapshotted daily from launch, so the denominator is real launches.</p>' +
        '<div class="rule-chips"><span>RESERVE ≥ ' + money(state.threshold) + '</span><span>24H VOLUME &gt; $0</span><span>WILSON 95% CI</span></div>' +
        '</div><div class="funnel"><h3>Where the cohort goes</h3>' +
        funnelBar("Launched", d7.n || d30.n, Math.max(d7.n || d30.n, 1), "track-full", fmtNum(d7.n || d30.n)) +
        funnelBar("Alive @ D7", d7.k === null ? 0 : d7.k, Math.max(d7.n || d30.n, 1), "d7", d7.k === null ? "not yet read" : String(d7.k)) +
        (isCensored()
          ? '<div class="funnel-bar"><span class="flabel">Alive @ D30</span><div class="funnel-track censored"><span>censored · day 30 not reached</span></div><span class="funnel-value">—</span></div>'
          : funnelBar("Alive @ D30", d30.k === null ? 0 : d30.k, Math.max(d7.n || d30.n, 1), "", d30.k === null ? "—" : String(d30.k))) +
        '</div></div>';
    }
    hero.innerHTML = html;
    if (state.firstPaint) {
      hero.classList.add("animate-in");
      setTimeout(function () { hero.classList.remove("animate-in"); }, 450);
    }
  }
  function fmtNum(n) { return Number(n).toLocaleString("en-US"); }
  function funnelBar(label, value, max, cls, valueText) {
    var w = max > 0 ? Math.max(0, Math.min(100, value / max * 100)) : 0;
    return '<div class="funnel-bar"><span class="flabel">' + esc(label) + '</span>' +
      '<div class="funnel-track"><div class="funnel-fill ' + cls + '" style="width:' + w.toFixed(2) + '%"></div></div>' +
      '<span class="funnel-value">' + esc(valueText) + '</span></div>';
  }

  /* ---------- render: decay curve (seed data, measured 4 Dec 2026) ---------- */
  function renderDecay() {
    var seed = decaySeed();
    var host = $("decay-chart");
    var tableHost = $("decay-table");
    if (!seed) { host.innerHTML = "<p class='note'>Decay data unavailable.</p>"; return; }
    var ages = seed.ages;
    var pads = ["pump-fun", "meteora-dbc", "raydium-launchlab"];
    var colors = { "pump-fun": "#1E6B3A", "meteora-dbc": "#2E4A8A", "raydium-launchlab": "#8A7F63" };
    var W = 640, H = 260, L = 64, R = 16, T = 20, B = 44;
    var logMin = -1, logMax = 3.5;
    function X(i) { return L + i * (W - L - R) / (ages.length - 1); }
    function Y(v) {
      var lv = Math.log10(Math.max(v, 0.1));
      return T + (logMax - lv) / (logMax - logMin) * (H - T - B);
    }
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="presentation">';
    [0.1, 1, 10, 100, 1000].forEach(function (tick) {
      var y = Y(tick);
      svg += '<line x1="' + L + '" y1="' + y.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y.toFixed(1) + '" stroke="#D8CBA9" stroke-width="1"/>' +
        '<text x="' + (L - 8) + '" y="' + (y + 4).toFixed(1) + '" fill="#7C7460" font-size="11" text-anchor="end">' + tick + '</text>';
    });
    svg += '<text x="16" y="' + (T + 4) + '" fill="#7C7460" font-size="11">indexed pools / hour (log scale)</text>';
    ages.forEach(function (a, i) {
      /* Last label sits at the right edge (X = W - R); middle anchor clips
         it ("30–37d" -> "30–37c"), so anchor the last label to its end. */
      var last = i === ages.length - 1;
      svg += '<text x="' + X(i).toFixed(1) + '" y="' + (H - 12) + '" fill="#7C7460" font-size="11" text-anchor="' + (last ? "end" : "middle") + '">' + esc(a) + '</text>';
    });
    pads.forEach(function (dex) {
      var vals = seed.indexed_per_hour[dex];
      var pts = vals.map(function (v, i) { return X(i).toFixed(1) + "," + Y(v).toFixed(1); }).join(" ");
      svg += '<polyline points="' + pts + '" fill="none" stroke="' + colors[dex] + '" stroke-width="2"/>';
      vals.forEach(function (v, i) {
        svg += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(v).toFixed(1) + '" r="4" fill="' + colors[dex] + '" data-pad="' + dex + '" data-detail="' + esc(NAMES[dex] + " · " + ages[i] + " · " + v + " indexed pools/hour (measured 4 Dec 2026)") + '" data-detail-target="detail-decay"><title>' + esc(NAMES[dex] + " " + ages[i] + ": " + v + "/hour") + '</title></circle>';
      });
      var last = vals[vals.length - 1];
      svg += '<text x="' + (X(vals.length - 1) + 10).toFixed(1) + '" y="' + (Y(last) + 4).toFixed(1) + '" fill="' + colors[dex] + '" font-size="11">' + esc(NAMES[dex]) + '</text>';
    });
    svg += "</svg>";
    host.innerHTML = svg;
    var rows = pads.map(function (dex) {
      var s = seed.snapshot_oct05_12[dex] || {};
      return "<tr><td>" + esc(NAMES[dex]) + "</td><td class='num'>" + fmtNum(s.launched || 0) +
        "</td><td class='num'>" + fmtNum(s.still_indexed || 0) + "</td><td class='num'>" +
        (s.launched ? ((s.still_indexed || 0) / s.launched * 100).toFixed(2) + "%" : "—") + "</td></tr>";
    }).join("");
    tableHost.innerHTML = "<table><thead><tr><th>Launchpad</th><th class='num'>Launched Oct 5–12</th>" +
      "<th class='num'>Still indexed at collection</th><th class='num'>Indexed fraction</th></tr></thead><tbody>" + rows + "</tbody></table>" +
      "<p class='panel-note'>Pump.fun 7–14d read ~2,100/h — same order as its launch rate; those pools are genuinely 7 days old, so Pump.fun barely decays by day 14 and the cliff sits between ~14d and ~30d. Meteora and Raydium decay earlier and more gradually. Boop.fun: 0 launches, no curve.</p>";
    $("decay-figure").setAttribute("aria-label",
      "Indexed pools per hour by pool age, log scale. Pump.fun falls from about 1,374 per hour at 0 to 24 hours to about 8.7 at 30 to 37 days. Meteora DBC falls from about 74 to about 0.3. Raydium Launchlab falls from about 19 to about 0.5. Measured 4 December 2026.");
  }

  /* ---------- render: forward cohorts ---------- */
  function renderForward() {
    var host = $("forward-body");
    var decCohorts = Object.keys(state.docs).filter(function (c) { return isLiveCohort(c); });
    if (!decCohorts.length) {
      host.innerHTML = '<div class="amber-card"><h3>Status: collecting — first day-7 reads Dec 8</h3>' +
        '<p>December launches are being snapshotted daily from 4 Dec 2026, so their denominator is real launches — not the live index. Cohort 2026-11-30 is already being snapshotted; cohort 2026-12-07 starts Dec 7.</p>' +
        '<p>Day-7 survival becomes measurable Dec 8–14 (Nov 30 cohort first, Dec 7 cohort from Dec 14), before the 15 Dec submission deadline. ' +
        'Day-30 for December launches lands in January, after the hackathon — the decay curve above is the day-30 evidence for this demo.</p>' +
        '<p class="mono">Next read: checker.py --cohort 2026-11-30 --day 7 (from Dec 8)</p></div>';
      return;
    }
    var rows = "";
    decCohorts.sort().forEach(function (c) {
      [7, 30].forEach(function (d) {
        var doc = state.docs[c][d];
        if (!doc) return;
        ORDER.forEach(function (dex) {
          var s = (doc.per_launchpad || {})[dex];
          if (!s || !s.n) return;
          var rate = rateOf({ n: s.n, k1000: s.survived_1000 }, 1000);
          rows += "<tr><td>" + esc(cohortLabel(WEEK_BY_COHORT[c] ? WEEK_BY_COHORT[c].code : c)) + "</td><td>Day " + d +
            "</td><td>" + esc(NAMES[dex]) + "</td><td class='num'>" + s.n.toLocaleString("en-US") +
            "</td><td class='num'>" + pct(rate) + "</td></tr>";
        });
      });
    });
    host.innerHTML = rows
      ? "<table><thead><tr><th>Cohort</th><th>Day</th><th>Launchpad</th><th class='num'>N (launches)</th><th class='num'>Passing ≥$1,000</th></tr></thead><tbody>" + rows + "</tbody></table>" +
        "<p class='panel-note'>Forward cohorts — snapshotted daily from launch. These rates have a real launch denominator.</p>"
      : '<div class="amber-card"><h3>Status: collecting — first day-7 read Dec 11</h3><p>December launches are being snapshotted daily from 4 Dec 2026.</p></div>';
  }

  /* ---------- render: survivors-only labels ---------- */
  function renderSurvivorsNotes() {
    var show = hasRetrospective() && state.loaded;
    document.querySelectorAll("[data-survivors-note]").forEach(function (el) {
      el.textContent = show ? RETRO_LABEL + "." : "";
      el.classList.toggle("hidden", !show);
    });
  }

  /* ---------- render: cards ---------- */
  function renderCards() {
    var wrap = els.cards;
    var t = state.threshold;
    var retro = hasRetrospective();
    els["cards-side"].textContent = "sorted by Day " + state.day + " share ↓" + (retro ? " · survivors-only" : "");
    var html = "";
    padsInScope().forEach(function (dex) {
      var s7 = padSummary(dex, 7), s30 = padSummary(dex, 30);
      var s = state.day === 7 ? s7 : s30;
      var rate = rateOf(s, t);
      var ci = ciOf(s, t);
      var r7 = rateOf(s7, t), r30 = rateOf(s30, t);
      var n = s.n;
      html += '<article class="card" data-pad="' + dex + '"><div class="card-head"><h3>' + esc(NAMES[dex]) + '</h3>' +
        '<span class="n">N = ' + n.toLocaleString("en-US") + '</span></div>';
      if (isCensored() && state.day === 30) {
        /* Censored first: a live cohort has no day-30 doc at all, so the
           hasDoc check below would mislabel it "No data". */
        html += '<p class="card-stat censored">—<span class="sub">not yet matured</span></p></article>';
        return;
      }
      if (!s.hasDoc) {
        html += '<p class="card-empty">No data for this slice yet.</p></article>';
        return;
      }
      if (n === 0) {
        html += '<p class="card-empty">' + esc(NAMES[dex]) + ' — 0 launches in Oct–Dec 2026. Nothing to estimate.</p></article>';
        return;
      }
      html += '<p class="card-stat">' + pct(rate) +
        '<span class="sub">' + (s["k" + t] === null ? "—" : s["k" + t]) + '/' + n + ' of still-indexed pools</span></p>';
      if (ci) {
        var lo = ci[0] * 100, hi = ci[1] * 100, pt = (rate === null ? 0 : rate * 100);
        html += '<div class="ci-track"><div class="ci-band" style="left:' + lo.toFixed(1) + '%;width:' + Math.max(0, hi - lo).toFixed(1) + '%"></div>' +
          '<div class="ci-dot" style="left:' + pt.toFixed(1) + '%"></div></div>' +
          '<div class="ci-axis"><span>0%</span><span>Wilson 95% CI ' + pct(ci[0]) + ' – ' + pct(ci[1]) + '</span><span>100%</span></div>';
      } else {
        html += '<p class="ci-suppressed">n &lt; 30 — Wilson CI suppressed (a 0/12 result is not a rate).</p>';
      }
      html += '<div class="micro-pair"><span class="d7">D7&nbsp;&nbsp;' + pct(r7) + '</span>' +
        '<span class="d30">D30&nbsp;' + (isCensored() ? 'censored' : pct(r30)) + '</span></div>' +
        '<div class="card-rule"></div>' + miniDots(dex, state.day, t) + '</article>';
    });
    wrap.innerHTML = html;
    if (state.firstPaint) {
      wrap.classList.add("animate-in");
      setTimeout(function () { wrap.classList.remove("animate-in"); }, 450);
    }
  }
  function miniDots(dex, day, t) {
    var s = padSummary(dex, day);
    if (!s.n) return "";
    var dots = "";
    var total = Math.min(s.n, 20);
    var filled = 0;
    if (s.n <= 20) filled = s["k" + t] || 0;
    else { var r = rateOf(s, t); filled = r === null ? 0 : Math.round(r * 20); }
    for (var i = 0; i < total; i++) {
      dots += '<span class="mdot ' + (i < filled ? "alive" : "dead") + '"></span>';
    }
    return '<div class="mini-dots" aria-hidden="true">' + dots + '</div>';
  }

  /* ---------- render: chart 1.1 grouped bars ---------- */
  function renderBars() {
    var host = els["bars-11"];
    var t = state.threshold;
    if (isBoop()) {
      host.innerHTML = boopCard();
      els["chart-11"].setAttribute("aria-label", "Boop.fun: 0 launches in Oct–Dec 2026. Nothing to estimate.");
      return;
    }
    if (isNoMatch()) {
      host.innerHTML = "";
      return;
    }
    var html = "";
    var summaryParts = [];
    padsInScope().forEach(function (dex) {
      var s7 = padSummary(dex, 7), s30 = padSummary(dex, 30);
      if (!s7.hasDoc && !s30.hasDoc && !s7.n && !s30.n) return;
      var n = Math.max(s7.n, s30.n);
      html += '<div class="bar-group" data-pad="' + dex + '"><div class="bar-group-head"><span class="gname">' + esc(NAMES[dex]) +
        '</span><span class="gn">n = ' + n.toLocaleString("en-US") + '</span></div>';
      html += barRow(dex, 7, s7, t, "Day 7");
      html += barRow(dex, 30, s30, t, "Day 30");
      html += "</div>";
      var r30 = rateOf(s30, t);
      if (r30 !== null) summaryParts.push(NAMES[dex] + " day 30 " + pct(r30));
    });
    host.innerHTML = html || "<p class='note'>No evaluated pools for this slice yet.</p>";
    els["chart-11"].setAttribute("aria-label",
      "Survival by launchpad, day 7 versus day 30, at the " + money(t) + " threshold. " +
      (summaryParts.length ? summaryParts.join("; ") + "." : "No data yet.") +
      (hasRetrospective() ? " These are shares of still-indexed pools, survivors-only." : ""));
    if (state.firstPaint) {
      host.classList.add("animate-in");
      setTimeout(function () { host.classList.remove("animate-in"); }, 450);
    }
  }
  function barRow(dex, day, s, t, label) {
    var rate = rateOf(s, t);
    var ci = ciOf(s, t);
    var detail = NAMES[dex] + " · day " + day + " · " + pct(rate) +
      (ci ? " · 95% CI " + pct(ci[0]) + "–" + pct(ci[1]) : "") + " · n=" + s.n;
    var grid = [0, 25, 50, 75, 100].map(function (g) {
      return '<span class="gridline" style="left:' + g + '%"></span>';
    }).join("");
    var track;
    if (day === 30 && isCensored()) {
      track = '<div class="bar-track censored-bar"><span>censored · day 30 not reached</span></div>';
    } else if (!s.hasDoc) {
      track = '<div class="bar-track nodata"><span>not collected</span></div>';
    } else if (rate === null) {
      track = '<div class="bar-track nodata"><span>not measured at this threshold</span></div>';
    } else {
      var w = (rate * 100);
      var whisker = ci ? '<span class="whisker" style="left:' + (ci[0] * 100).toFixed(1) + '%;width:' + ((ci[1] - ci[0]) * 100).toFixed(1) + '%"></span>' : "";
      track = '<div class="bar-track">' + grid + whisker +
        '<div class="bar-fill' + (day === 30 ? " d30" : "") + '" style="width:' + w.toFixed(1) + '%"></div>' +
        '<span class="bval" style="position:absolute;left:calc(' + w.toFixed(1) + '% + 6px);top:2px;font-size:11px;color:var(--text-2)">' + pct(rate) + '</span></div>';
    }
    var nCell = s.hasDoc ? ("n=" + s.n + (s.n > 0 && s.n < 30 ? " · no CI" : "")) : "—";
    return '<div class="bar-row" data-pad="' + dex + '" data-detail="' + esc(detail) + '" data-detail-target="detail-11" tabindex="0">' +
      '<span class="blabel">' + label + '</span>' + track +
      '<span class="bvalue">' + nCell + '</span></div>';
  }
  function boopCard() {
    return '<div class="amber-card"><h3>Boop.fun — 0 launches in Oct–Dec 2026. Nothing to estimate.</h3>' +
      '<p>The live index holds only 3 Boop.fun pools ever, the newest created 2 May 2025. There is no cohort to measure — this is not a 0% survival rate.</p></div>';
  }

  /* ---------- render: dot wall ---------- */
  function wallOutcomes(dex, day) {
    /* Per-pool outcomes when the results doc carries them; otherwise
       aggregate counts. Returns an array of booleans (passed the rule). */
    var out = [];
    var haveOutcomes = false;
    selectedCohorts().forEach(function (c) {
      var doc = (state.docs[c] || {})[day];
      if (!doc || !doc.outcomes || !doc.outcomes[dex]) return;
      haveOutcomes = true;
      doc.outcomes[dex].forEach(function (o) {
        out.push(!!(o.survived_by_threshold && o.survived_by_threshold[String(state.threshold)]));
      });
    });
    if (haveOutcomes) return out;
    var s = padSummary(dex, day);
    if (!s.n || s["k" + state.threshold] === null) return null;
    var arr = [];
    for (var i = 0; i < s.n; i++) arr.push(i < s["k" + state.threshold]);
    return arr;
  }
  function renderWall() {
    var host = els.wall;
    var t = state.threshold;
    var sub = document.querySelector("#wall-section .side");
    if (sub) {
      sub.textContent = hasRetrospective()
        ? "Each dot is one still-indexed pool. Filled = passed the rule."
        : "Each dot is one token. Filled = survived the rule.";
    }
    if (isBoop()) {
      host.innerHTML = boopCard();
      return;
    }
    if (isNoMatch()) { host.innerHTML = ""; return; }
    var html = "";
    padsInScope().forEach(function (dex) {
      var s = padSummary(dex, state.day);
      var label = NAMES[dex];
      if (isCensored() && state.day === 30) {
        /* Censored first, same reason as the cards: a live cohort has no
           day-30 doc at all, so the no-data branch would mislabel it. */
        html += '<div class="wall-row"><span class="wall-label">' + esc(label) + '</span><p class="wall-empty">Censored — day 30 not reached for this cohort.</p></div>';
        return;
      }
      if (!s.hasDoc && !s.n) {
        html += '<div class="wall-row"><span class="wall-label">' + esc(label) + '</span><p class="wall-empty">No data for this slice yet.</p></div>';
        return;
      }
      if (s.n === 0) {
        html += '<div class="wall-row"><span class="wall-label">' + esc(label) + '</span><p class="wall-empty">0 launches in Oct–Dec 2026. Nothing to estimate.</p></div>';
        return;
      }
      var dots = wallOutcomes(dex, state.day);
      if (!dots) {
        html += '<div class="wall-row"><span class="wall-label">' + esc(label) + '</span><p class="wall-empty">Threshold not measured in this sample.</p></div>';
        return;
      }
      var parts = dots.map(function (alive) {
        return '<span class="wdot ' + (alive ? "alive" : "dead") + '" data-pad="' + dex + '" data-detail="' +
          esc(NAMES[dex] + " · day " + state.day + " · " + (alive ? "passed the rule" : "did not survive")) +
          '" data-detail-target="detail-wall" tabindex="0"></span>';
      }).join("");
      html += '<div class="wall-row"><span class="wall-label">' + esc(label) + ' · n=' + s.n + '</span>' +
        '<div class="wall-dots">' + parts + '</div></div>';
    });
    host.innerHTML = html;
    var total = 0, passed = 0;
    padsInScope().forEach(function (dex) {
      var d = wallOutcomes(dex, state.day);
      if (d) { total += d.length; passed += d.filter(function (x) { return x; }).length; }
    });
    els.wall.setAttribute("role", "img");
    els.wall.setAttribute("aria-label", total
      ? passed + " of " + total + " still-indexed pools passed the rule at day " + state.day + "."
      : "No pools in this slice.");
  }

  /* ---------- render: chart 1.2 small multiples ---------- */
  function renderPanels() {
    var host = els["panels-12"];
    var t = state.threshold;
    if (isBoop()) { host.innerHTML = boopCard(); return; }
    if (isNoMatch()) { host.innerHTML = ""; return; }
    var html = "";
    var single = state.pad !== "all";
    padsInScope().forEach(function (dex) {
      html += panelSvg(dex, t, single);
    });
    host.innerHTML = html;
    host.classList.toggle("single", single);
    var parts = [];
    padsInScope().forEach(function (dex) {
      var s30 = padSummary(dex, 30);
      var r = rateOf(s30, t);
      if (r !== null) parts.push(NAMES[dex] + " day 30 " + pct(r));
    });
    els["chart-12"].setAttribute("aria-label",
      "Survival across cohort weeks, one panel per launchpad. " +
      (parts.length ? parts.join("; ") + "." : "No data yet.") +
      (hasRetrospective() ? " Shares of still-indexed pools, survivors-only." : ""));
  }
  function panelSvg(dex, t, single) {
    var W = 300, H = 110, L = 30, R = 8, T = 8, B = 18;
    function X(i) { return L + i * (W - L - R) / (WEEKS.length - 1); }
    function Y(v) { return T + (1 - v / 100) * (H - T - B); }
    var s7 = [], s30 = [];
    WEEKS.forEach(function (w, i) {
      var d7 = (state.docs[w.cohort] || {})[7];
      var d30 = (state.docs[w.cohort] || {})[30];
      function rate(doc) {
        if (!doc) return null;
        var p = (doc.per_launchpad || {})[dex];
        if (!p || !p.n) return null;
        var k = p["survived_" + t];
        return (k === null || k === undefined) ? null : k / p.n;
      }
      s7.push({ i: i, v: rate(d7), week: w });
      s30.push({ i: i, v: rate(d30), week: w, censored: w.live && !d30 });
    });
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="presentation">';
    [0, 50, 100].forEach(function (g) {
      svg += '<line x1="' + L + '" y1="' + Y(g).toFixed(1) + '" x2="' + (W - R) + '" y2="' + Y(g).toFixed(1) + '" stroke="#D8CBA9" stroke-width="1"/>' +
        '<text x="' + (L - 4) + '" y="' + (Y(g) + 3).toFixed(1) + '" fill="#7C7460" font-size="9" text-anchor="end">' + g + '</text>';
    });
    /* Selected-week vertical rule. */
    if (state.cohort !== "all" && state.cohort !== "pilot") {
      var sel = null;
      WEEKS.forEach(function (w, i) { if (w.code === state.cohort) sel = i; });
      if (sel !== null) {
        svg += '<line x1="' + X(sel).toFixed(1) + '" y1="' + T + '" x2="' + X(sel).toFixed(1) + '" y2="' + (H - B) + '" stroke="#1E6B3A" stroke-width="1" opacity="0.4"/>';
      }
    }
    /* "Today" dashed amber rule after the last Oct week. */
    svg += '<line x1="' + X(4).toFixed(1) + '" y1="' + T + '" x2="' + X(4).toFixed(1) + '" y2="' + (H - B) + '" stroke="#96600A" stroke-width="1" stroke-dasharray="3,3" opacity="0.6"/>';
    function series(arr, bright) {
      var pts = arr.filter(function (p) { return p.v !== null && !p.censored; });
      var d = "";
      for (var i = 0; i + 1 < pts.length; i++) {
        if (pts[i + 1].i === pts[i].i + 1) {
          d += (d ? " L" : "M") + X(pts[i].i).toFixed(1) + "," + Y(pts[i].v * 100).toFixed(1) +
            " L" + X(pts[i + 1].i).toFixed(1) + "," + Y(pts[i + 1].v * 100).toFixed(1);
        }
      }
      var out = "";
      if (d) out += '<path d="' + d + '" fill="none" stroke="#1E6B3A" stroke-width="2" opacity="' + bright + '"/>';
      arr.forEach(function (p) {
        if (p.v === null) return;
        if (p.censored) {
          out += '<circle cx="' + X(p.i).toFixed(1) + '" cy="' + Y(p.v * 100).toFixed(1) + '" r="4" fill="none" stroke="#96600A" stroke-width="2"/>';
        } else {
          out += '<circle cx="' + X(p.i).toFixed(1) + '" cy="' + Y(p.v * 100).toFixed(1) + '" r="3.5" fill="#1E6B3A" opacity="' + bright + '"' +
            ' data-pad="' + dex + '" data-detail="' + esc(NAMES[dex] + " · " + p.week.label + " · day " + (arr === s7 ? 7 : 30) + " · " + pct(p.v)) + '" data-detail-target="detail-12"><title>' + esc(p.week.label + ": " + pct(p.v)) + '</title></circle>';
        }
      });
      return out;
    }
    svg += series(s7, state.day === 7 ? "1" : "0.45");
    svg += series(s30, state.day === 30 ? "1" : "0.45");
    [0, 2, 4].forEach(function (i) {
      svg += '<text x="' + X(i).toFixed(1) + '" y="' + (H - 4) + '" fill="#7C7460" font-size="9" text-anchor="middle">' + esc(WEEKS[i].label) + '</text>';
    });
    svg += "</svg>";
    var hasAny = s7.some(function (p) { return p.v !== null; }) || s30.some(function (p) { return p.v !== null; });
    return '<div class="panel-card" data-pad="' + dex + '"><h3>' + esc(NAMES[dex]) + '</h3>' +
      (hasAny ? svg : "<p class='note'>No data yet for this launchpad.</p>") +
      '<p class="axis-note">Day 7 solid · Day 30 ' + (state.day === 30 ? "bright" : "dimmed") + ' · hollow amber = censored</p></div>';
  }

  /* ---------- render: chart 1.3 dumbbell ---------- */
  function renderDumbbell() {
    var host = els["dumbbell-13"];
    var t = state.threshold;
    els["chart-13-side"].textContent = "Day " + state.day + " · liquidity ≥ threshold · Survival %, at $500 / $1,000 / $5,000 reserve cutoffs.";
    if (isBoop()) { host.innerHTML = boopCard(); return; }
    if (isNoMatch()) { host.innerHTML = ""; return; }
    if (isCensored() && state.day === 30) {
      host.innerHTML = '<div class="amber-card"><h3>Threshold sensitivity at day 30 unavailable for live cohorts.</h3>' +
        '<p>Switch to Day 7 or an Oct cohort.</p></div>';
      return;
    }
    var W = 640, H = 240;
    var x0 = 150, x1 = 520;
    function X(v) { return x0 + (v / 100) * (x1 - x0); }
    var pads = padsInScope().filter(function (dex) {
      var s = padSummary(dex, state.day);
      return s.hasDoc && s.n > 0;
    });
    if (!pads.length) { host.innerHTML = "<p class='note'>No evaluated pools for this slice yet.</p>"; return; }
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="presentation">';
    [0, 50, 100].forEach(function (g) {
      svg += '<line x1="' + x0 + '" y1="8" x2="' + x0 + '" y2="' + (H - 24) + '" stroke="#D8CBA9" stroke-width="1" opacity="0"/>';
      svg += '<text x="' + X(g).toFixed(1) + '" y="' + (H - 8) + '" fill="#7C7460" font-size="11" text-anchor="middle">' + g + '%</text>';
    });
    pads.forEach(function (dex, i) {
      var y = 30 + i * 44;
      var s = padSummary(dex, state.day);
      var vals = THRESHOLDS.map(function (th) { return rateOf(s, th); });
      /* Highlight band at the selected threshold's point. */
      var selV = vals[THRESHOLDS.indexOf(t)];
      if (selV !== null) {
        svg += '<rect x="' + (X(selV * 100) - 15).toFixed(1) + '" y="' + (y - 14) + '" width="30" height="28" fill="#1E6B3A" opacity="0.08"/>';
      }
      var pts = vals.map(function (v, j) { return v === null ? null : { x: X(v * 100), v: v, th: THRESHOLDS[j] }; }).filter(Boolean);
      if (pts.length > 1) {
        svg += '<line x1="' + pts[0].x.toFixed(1) + '" y1="' + y + '" x2="' + pts[pts.length - 1].x.toFixed(1) + '" y2="' + y + '" stroke="#1E6B3A" stroke-width="1.5" opacity="0.3"/>';
      }
      svg += '<text x="8" y="' + (y + 4) + '" fill="#221D14" font-size="12">' + esc(NAMES[dex]) + '</text>';
      vals.forEach(function (v, j) {
        if (v === null) return;
        var cx = X(v * 100);
        var fill = j === 0 ? "#1E6B3A" : (j === 1 ? "#1E6B3A" : "none");
        var op = j === 1 ? "0.6" : "1";
        svg += '<circle cx="' + cx.toFixed(1) + '" cy="' + y + '" r="5" fill="' + fill + '" fill-opacity="' + op + '" stroke="#1E6B3A" stroke-width="1.5"' +
          ' data-pad="' + dex + '" data-detail="' + esc(NAMES[dex] + " · day " + state.day + " · ≥" + money(THRESHOLDS[j]) + " · " + pct(v)) + '" data-detail-target="detail-13"><title>' + esc(money(THRESHOLDS[j]) + ": " + pct(v)) + '</title></circle>';
      });
      var v500 = vals[0], v5000 = vals[2];
      var label = "—";
      if (v500 !== null && v5000 !== null) {
        var drop = (v500 - v5000) * 100;
        label = pct(v5000) + "  (−" + drop.toFixed(1) + " pp)";
      } else if (v5000 !== null) label = pct(v5000);
      var dropBig = v500 !== null && v5000 !== null && (v500 - v5000) * 100 > 10;
      svg += '<text x="' + (x1 + 12) + '" y="' + (y + 4) + '" fill="' + (dropBig ? "#96600A" : "#8A7F63") + '" font-size="12">' + esc(label) + '</text>';
    });
    svg += '<text x="' + x0 + '" y="16" fill="#7C7460" font-size="11">$500</text>' +
      '<text x="' + ((x0 + x1) / 2).toFixed(0) + '" y="16" fill="#7C7460" font-size="11" text-anchor="middle">$1,000 (primary)</text>' +
      '<text x="' + x1 + '" y="16" fill="#7C7460" font-size="11" text-anchor="end">$5,000</text>';
    svg += "</svg>";
    host.innerHTML = svg;
    els["chart-13"].setAttribute("aria-label",
      "Threshold sensitivity at day " + state.day + ". " +
      pads.map(function (dex) {
        var s = padSummary(dex, state.day);
        return NAMES[dex] + ": " + pct(rateOf(s, 500)) + " at $500, " + pct(rateOf(s, 1000)) + " at $1,000, " + pct(rateOf(s, 5000)) + " at $5,000";
      }).join("; ") + "." + (hasRetrospective() ? " Shares of still-indexed pools, survivors-only." : ""));
  }

  /* ---------- render: chart 1.4 (stage split — data gap) ---------- */
  function renderSplit() {
    var host = els["split-14"];
    if (isCensored() && state.day === 30) {
      host.innerHTML = '<div class="amber-card"><h3>Bonding vs graduated — censored</h3>' +
        '<p>Day-30 stage split is unavailable for live cohorts. Switch to Day 7 or an Oct cohort.</p></div>';
      return;
    }
    host.innerHTML = '<div class="amber-card"><h3>Bonding vs graduated — not yet available</h3>' +
      '<p>Snapshots record each pool’s stage (bonding-curve vs graduated), but checker results do not yet aggregate survival by stage, so no rates are shown here rather than invented ones.</p>' +
      '<p>Heuristic for context: Pump.fun, Meteora DBC, and Boop.fun create bonding-curve pools; Raydium LaunchLab pools are AMM pools. Once the checker emits per-stage splits, this chart renders grouped columns per launchpad with n &lt; 30 suppression.</p></div>';
  }

  /* ---------- render: table ---------- */
  function rowData() {
    var t = state.threshold;
    return padsInScope().map(function (dex) {
      var s7 = padSummary(dex, 7), s30 = padSummary(dex, 30);
      var s = state.day === 7 ? s7 : s30;
      var rate = rateOf(s, t);
      var ci = ciOf(s, t);
      return {
        dex: dex, name: NAMES[dex], n: s.n,
        alive7: s7["k" + t], alive30: s30["k" + t],
        rate: rate, ci: ci,
        s500: s["k500"], s1000: s["k1000"], s5000: s["k5000"],
        hasDoc: s7.hasDoc || s30.hasDoc, n30: s30.n
      };
    });
  }
  function renderTable() {
    var t = state.threshold;
    var rows = rowData();
    var key = state.sort.key, dir = state.sort.dir;
    function numVal(r) {
      if (key === "n") return r.n;
      if (key === "alive7") return r.alive7 === null ? -1 : r.alive7;
      if (key === "alive30") return r.alive30 === null ? -1 : r.alive30;
      if (key === "rate") return r.rate === null ? -1 : r.rate;
      if (key === "s500") return r.s500 === null ? -1 : r.s500;
      if (key === "s1000") return r.s1000 === null ? -1 : r.s1000;
      if (key === "s5000") return r.s5000 === null ? -1 : r.s5000;
      return 0;
    }
    rows.sort(function (a, b) { return (numVal(a) - numVal(b)) * dir; });
    document.querySelectorAll("#cohort-table th.sortable").forEach(function (th) {
      var caret = th.querySelector(".caret");
      if (caret) caret.textContent = th.getAttribute("data-sort") === key ? (dir === -1 ? " ▼" : " ▲") : "";
    });
    var html = "";
    rows.forEach(function (r) {
      if (!r.hasDoc && r.n === 0) {
        html += '<tr data-pad="' + r.dex + '"><td data-label="Launchpad">' + esc(r.name) + '</td>' +
          '<td colspan="8" class="note" data-label="Note">no data for this slice yet</td></tr>';
        return;
      }
      if (r.n === 0) {
        html += '<tr data-pad="' + r.dex + '"><td data-label="Launchpad">' + esc(r.name) + '</td>' +
          '<td colspan="8" class="note" data-label="Note">0 launches in Oct–Dec 2026. Nothing to estimate.</td></tr>';
        return;
      }
      function cell(v, label) {
        return '<td class="num" data-label="' + label + '">' + (v === null || v === undefined ? "—" : v) + '</td>';
      }
      var ciText = r.ci ? pct(r.ci[0]) + " – " + pct(r.ci[1]) : (r.n < 30 ? '<span class="suppressed">n&lt;30 suppressed</span>' : "—");
      html += '<tr data-pad="' + r.dex + '"><td data-label="Launchpad">' + esc(r.name) + '</td>' +
        cell(r.n, "N") + cell(r.alive7, "Alive D7") + cell(r.alive30, "Alive D30") +
        cell(pct(r.rate), "Survival %") +
        '<td class="num" data-label="Wilson 95% CI">' + ciText + '</td>' +
        cell(r.s500, "@$500") + cell(r.s1000, "@$1k") + cell(r.s5000, "@$5k") + '</tr>';
    });
    tableBody.innerHTML = html;
    var note = "Thresholds $500 / $1,000 / $5,000 change the reserve floor only; the 24h-volume > $0 condition always applies. Data by CoinGecko API.";
    if (hasRetrospective()) {
      note = "† Survival % here is the " + RETRO_LABEL + ". " + note;
    }
    els["table-note"].textContent = note;
  }

  /* ---------- render: footer + states ---------- */
  function renderFooter() {
    var at = latestGeneratedAt();
    els.fetched.textContent = at ? "· Fetched " + at : "";
  }
  function renderStates() {
    var nomatch = isNoMatch();
    els.nomatch.classList.toggle("hidden", !nomatch);
    if (nomatch) {
      els["nomatch-text"].textContent = "Nothing was collected for " + cohortLabel(state.cohort) +
        " day " + state.day + " yet. Try another cohort, or clear the filters (keeps cohort and day).";
    }
    els["empty-state"].classList.toggle("hidden", !state.isPilot);
    ["cards-section", "chart-11-section", "wall-section", "chart-12-section", "chart-13-section", "chart-14-section", "table-section"].forEach(function (id) {
      var sec = $(id);
      if (sec) sec.classList.toggle("hidden", nomatch && id !== "table-section");
    });
  }

  /* ---------- master render ---------- */
  /* Fade the right edge of a wide table while columns wait off-screen. */
  function markScrollableTables() {
    document.querySelectorAll(".table-wrap").forEach(function (wrap) {
      function update() {
        var overflows = wrap.scrollWidth > wrap.clientWidth + 4;
        wrap.classList.toggle("can-scroll", overflows);
        wrap.classList.toggle("at-end",
          wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 4);
      }
      if (!wrap.dataset.fadeBound) {
        wrap.dataset.fadeBound = "1";
        wrap.addEventListener("scroll", update, { passive: true });
      }
      update();
    });
  }
  window.addEventListener("resize", markScrollableTables);

  function renderAll() {
    if (!state.loaded) return;
    syncControls();
    renderMasthead();
    renderHero();
    renderDecay();
    renderForward();
    renderCards();
    renderBars();
    renderWall();
    renderPanels();
    renderDumbbell();
    renderSplit();
    renderTable();
    renderFooter();
    renderSurvivorsNotes();
    renderStates();
    markScrollableTables();
    if (state.firstPaint) {
      state.firstPaint = false;
      document.body.classList.add("animate-in");
      setTimeout(function () { document.body.classList.remove("animate-in"); }, 450);
    }
  }

  /* ---------- load ---------- */
  function init() {
    readHash();
    bindControls();
    syncControls();
    var jobs = [];
    fetchTimeout("/api/cohorts", 1200).then(function (data) {
      WEEKS.forEach(function (w) {
        [7, 30].forEach(function (d) {
          jobs.push(loadDoc(w.cohort, d).then(function (doc) {
            if (doc) { (state.docs[w.cohort] = state.docs[w.cohort] || {})[d] = doc; }
          }));
        });
      });
      return Promise.all(jobs);
    }).then(function () {
      if (!Object.keys(state.docs).length) {
        return fetchTimeout("/api/sample", 1200).then(function (sample) {
          if (sample) {
            state.isPilot = true;
            state.pilotCohort = sample.cohort;
            state.docs[sample.cohort] = {};
            state.docs[sample.cohort][sample.day] = sample;
            if (state.cohort !== "all" && state.cohort !== "pilot") state.cohort = "pilot";
          }
        }).catch(function () { /* fall through to bootstrap */ });
      }
    }).then(function () {
      if (!Object.keys(state.docs).length) useBootstrap();
      state.loaded = true;
      buildChips();
      renderAll();
    }).catch(function () {
      useBootstrap();
      state.loaded = true;
      buildChips();
      renderAll();
    });

    function useBootstrap() {
      state.cached = true;
      state.isPilot = true;
      try {
        var boot = JSON.parse(document.getElementById("bootstrap").textContent);
        state.pilotCohort = boot.cohort;
        state.docs[boot.cohort] = {};
        state.docs[boot.cohort][boot.day] = boot;
        if (state.cohort !== "all" && state.cohort !== "pilot") state.cohort = "pilot";
      } catch (e) { /* no bootstrap: page stays in skeleton state */ }
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
