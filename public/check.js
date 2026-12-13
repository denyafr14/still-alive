/* Still Alive? checker — paste a mint, render the survival verdict.
 * Live checks go through a server-side CoinGecko proxy (the API has no
 * CORS and the key must never reach the browser): first the same-origin
 * /api/check (local server.py run), then the hosted backend below when
 * the page is statically hosted or the local server has no key. If both
 * are unreachable, bundled sample verdicts still render, labelled with
 * their capture time. All API strings are escaped before insertion.
 */
(function () {
  "use strict";

  var MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  var LIVE_BACKEND = "https://still-alive-checker.leviabdul03.workers.dev";
  var form = document.getElementById("check-form");
  var input = document.getElementById("mint-input");
  var button = document.getElementById("check-button");
  var formError = document.getElementById("form-error");
  var notice = document.getElementById("mode-notice");
  var chipsBox = document.getElementById("sample-chips");
  var section = document.getElementById("verdict-section");
  var cardBox = document.getElementById("verdict-card");
  var samples = {}; // mint -> {label, captured_at, verdict}

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function fmtUsd(value) {
    if (value == null || isNaN(value)) return "not available";
    if (Math.abs(value) >= 1e9) return "$" + (value / 1e9).toFixed(2) + "B";
    if (Math.abs(value) >= 1e6) return "$" + (value / 1e6).toFixed(2) + "M";
    if (Math.abs(value) >= 1000)
      return "$" + value.toLocaleString("en-US", { maximumFractionDigits: 0 });
    if (Math.abs(value) >= 1) return "$" + value.toFixed(2);
    if (value > 0) return "$" + value.toPrecision(3);
    return "$0";
  }

  function fmtPrice(value) {
    if (value == null || isNaN(value)) return "not available";
    if (value >= 1) return "$" + value.toLocaleString("en-US",
      { maximumFractionDigits: 4 });
    if (value > 0) return "$" + value.toPrecision(4);
    return "$0";
  }

  function fmtAge(days) {
    if (days == null) return "not available";
    if (days < 1) return Math.max(1, Math.round(days * 24)) + " hours";
    if (days < 60) return days.toFixed(1) + " days";
    if (days < 730) return Math.round(days) + " days";
    return (days / 365).toFixed(1) + " years";
  }

  function fmtTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toISOString().replace("T", " ").replace(/\..*$/, "") + " UTC";
  }

  var MONTHS = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  function fmtDocDate(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " +
      d.getUTCFullYear();
  }
  function fmtDocTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d)) return iso;
    var hh = ("0" + d.getUTCHours()).slice(-2);
    var mm = ("0" + d.getUTCMinutes()).slice(-2);
    return fmtDocDate(iso) + ", " + hh + ":" + mm + " UTC";
  }

  function shortMint(mint) {
    return mint.length > 16 ? mint.slice(0, 6) + "…" + mint.slice(-6) : mint;
  }

  function showNotice(text) {
    notice.textContent = text;
    notice.classList.remove("hidden");
  }
  function hideNotice() { notice.classList.add("hidden"); }
  function showFormError(text) {
    formError.textContent = text;
    formError.classList.remove("hidden");
  }
  function hideFormError() { formError.classList.add("hidden"); }

  function numberCell(label, value, sub) {
    return '<div class="number-cell"><div class="number-label">' + esc(label) +
      '</div><div class="number-value">' + esc(value) + "</div>" +
      (sub ? '<div class="number-sub">' + esc(sub) + "</div>" : "") + "</div>";
  }

  function renderVerdict(v, mode, capturedAt) {
    var token = v.token || {};
    var liq = v.liquidity || {};
    var origin = v.origin;
    var launchpad = v.launchpad;
    var html = "";
    html += '<article class="verdict-card status-' + esc(v.status) + '">';

    if (mode === "sample") {
      html += '<p class="sample-banner">Sample verdict, captured ' +
        esc(fmtDocTime(capturedAt)) + ". Paste the mint above for a " +
        "live check.</p>";
    }

    var filedIso = mode === "sample" ? capturedAt : v.checked_at;
    html += '<div class="stamp-wrap"><span class="stamp status-word">' +
      esc(v.status_label) + "</span></div>";
    if (filedIso) {
      html += '<p class="filed-note">filed ' + esc(fmtDocDate(filedIso)) +
        "</p>";
    }

    html += '<div class="token-id">';
    if (token.image_url && /^https?:\/\//.test(token.image_url)) {
      html += '<img class="token-img" src="' + esc(token.image_url) +
        '" alt="" loading="lazy" referrerpolicy="no-referrer" ' +
        'onerror="this.remove()">';
    }
    html += "<div>" +
      '<div class="token-name">' +
        esc(token.name || (v.status === "not-indexed"
          ? "Unknown token" : "Unnamed token")) + "</div>" +
      (token.symbol
        ? '<div class="token-symbol">' + esc(token.symbol) + "</div>" : "") +
      '<p class="milestone">' + esc(v.milestone) + "</p>" +
      '<div class="mint-line"><span class="mint-addr mono" title="' +
        esc(v.mint) + '">' + esc(shortMint(v.mint)) + "</span>" +
      '<button type="button" class="copy-btn" data-copy="' + esc(v.mint) +
        '">copy</button></div>' +
      "</div></div>";

    if (origin) {
      html += '<p class="origin-line">Origin: <strong>' +
        esc(origin.dex_label || origin.dex_id || "unknown") + "</strong>" +
        (origin.is_launchpad ? " (launchpad)" : "") +
        " · oldest indexed pool <strong>" + esc(fmtAge(origin.age_days)) +
        " old</strong> · " + esc(origin.pools_returned) +
        (origin.pools_returned === 1 ? " pool" : " pools") + " indexed" +
        (origin.pools_capped
          ? " (the endpoint caps at 20, so the age is a floor, " +
            "not the launch time)" : "");
      if (launchpad) {
        if (launchpad.completed) {
          html += ' · <span class="grad">graduated</span>' +
            (launchpad.completed_at
              ? " " + esc(fmtTime(launchpad.completed_at).slice(0, 10)) : "");
        } else if (launchpad.graduation_percentage != null) {
          html += " · bonding curve " +
            esc(Number(launchpad.graduation_percentage).toFixed(1)) +
            "% to graduation";
        }
      }
      html += "</p>";
    } else if (v.status === "not-indexed") {
      html += '<p class="origin-line">No pools in the CoinGecko index. ' +
        "In our 5–12 October cohort, about 99.85% of launches had " +
        "vanished from the index by day 30. This is what dead looks " +
        "like.</p>";
    }

    html += '<div class="numbers-grid">';
    html += numberCell("Liquidity, total reserve",
      fmtUsd(liq.total_reserve_in_usd),
      liq.main_pool ? "main pool: " + (liq.main_pool.dex_label || "") : "");
    html += numberCell("Volume, last 24 hours", fmtUsd(liq.volume_h24_usd),
      liq.volume_h24_usd === 0 ? "nobody traded in 24 hours" : "");
    html += numberCell("Price", fmtPrice(token.price_usd), "");
    if (token.market_cap_usd != null) {
      html += numberCell("Market cap", fmtUsd(token.market_cap_usd), "");
    } else {
      html += numberCell("FDV", fmtUsd(token.fdv_usd), "");
    }
    html += numberCell("Holders",
      v.holders && v.holders.count != null
        ? Number(v.holders.count).toLocaleString("en-US")
        : "not available",
      v.holders && v.holders.top10_percentage != null
        ? "top 10 hold " + Number(v.holders.top10_percentage).toFixed(1) + "%"
        : "");
    html += numberCell("GT score",
      v.gt_score ? String(Math.round(v.gt_score.score)) + " / 100"
                 : "not available",
      "CoinGecko's own score, not ours");
    html += "</div>";

    html += '<div class="checklist"><h3>Survival checklist</h3>';
    (v.checklist || []).forEach(function (item) {
      var mark = item.state === "pass" ? "✓"
        : item.state === "fail" ? "✗" : "—";
      html += '<div class="check-row ' + esc(item.state) + '">' +
        '<span class="check-mark" aria-hidden="true">' + mark + "</span>" +
        '<div class="check-main"><div class="check-label">' +
        esc(item.label) + "</div>" +
        (item.note ? '<div class="check-note">' + esc(item.note) + "</div>"
                   : "") +
        '</div><span class="leader" aria-hidden="true"></span>' +
        '<div class="check-value">' + esc(item.value) + "</div></div>";
    });
    html += "</div>";

    var br = v.base_rates;
    if (br) {
      html += '<div class="base-rates"><h3>Base rates: what usually happens</h3>' +
        '<p class="base-funnel"><span>~' +
        Number(br.launched).toLocaleString("en-US") + " launched</span>" +
        '<span class="arrow">→</span><span>~' +
        Number(br.still_indexed_at_day30).toLocaleString("en-US") +
        " still indexed at day 30</span>" +
        '<span class="arrow">→</span><span>≤ ~' +
        Number(br.with_real_liquidity_at_most).toLocaleString("en-US") +
        ' with real liquidity</span><span class="big">' +
        esc(br.upper_bound_label) + "</span></p>" +
        '<table class="base-table"><thead><tr><th>Launchpad</th>' +
        '<th class="num">Passed the rule / still indexed, day 30</th>' +
        "</tr></thead><tbody>";
      (br.per_launchpad_survivors_only || []).forEach(function (row) {
        html += "<tr><td>" + esc(row.label) +
          (row.note ? " (" + esc(row.note) + ")" : "") +
          '</td><td class="num">' + esc(row.passed) + " / " +
          esc(row.indexed) + "</td></tr>";
      });
      html += "</tbody></table>" +
        '<p class="base-caveat">' + esc(br.window) + ". " + esc(br.caveat) +
        "</p></div>";
    }

    html += '<div class="verdict-foot">' +
      '<span class="attrib-line">Data by CoinGecko API</span>' +
      '<span class="checked-at">' +
      (mode === "sample" ? "sample captured " + esc(fmtDocTime(capturedAt))
                         : "checked " + esc(fmtDocTime(v.checked_at))) +
      "</span></div>";
    html += "</article>";

    cardBox.innerHTML = html;
    section.classList.remove("hidden");
    var copyBtn = cardBox.querySelector("[data-copy]");
    if (copyBtn) {
      copyBtn.addEventListener("click", function () {
        var mint = copyBtn.getAttribute("data-copy");
        function done() { copyBtn.textContent = "copied"; }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(mint).then(done, function () {});
        }
      });
    }
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderLoading(mint) {
    cardBox.innerHTML = '<div class="loading-card">Pulling the file ' +
      'for <span class="mono">' + esc(shortMint(mint)) +
      "</span> and checking it against the index…</div>";
    section.classList.remove("hidden");
  }

  function setBusy(busy) {
    button.disabled = busy;
    button.textContent = busy ? "Checking…" : "Check";
  }

  function fetchCheck(base, mint) {
    return fetch(base + "/api/check?mint=" + encodeURIComponent(mint))
      .then(function (resp) {
        return resp.json().catch(function () { return {}; })
          .then(function (body) {
            return { status: resp.status, body: body };
          });
      });
  }

  function isVerdict(result) {
    return result.status === 200 && result.body && result.body.status;
  }

  function checkFailed(mint, message) {
    setBusy(false);
    if (samples[mint]) {
      showNotice(message + " Showing the bundled sample verdict for " +
        "this mint instead.");
      renderVerdict(samples[mint].verdict, "sample",
        samples[mint].captured_at);
    } else {
      section.classList.add("hidden");
      showNotice(message + " The sample verdicts above still work.");
    }
  }

  function liveCheck(mint) {
    hideNotice();
    hideFormError();
    setBusy(true);
    renderLoading(mint);
    // Same-origin first: a local server.py run with its own key wins.
    // Static hosting (404 / network error) or a keyless local server
    // (503) falls back to the hosted backend, which checks any mint.
    fetchCheck("", mint)
      .then(function (result) {
        if (isVerdict(result)) return result;
        if (result.status === 404 || result.status === 503) {
          return fetchCheck(LIVE_BACKEND, mint);
        }
        return result;
      }, function () {
        return fetchCheck(LIVE_BACKEND, mint);
      })
      .then(function (result) {
        if (isVerdict(result)) {
          setBusy(false);
          renderVerdict(result.body, "live");
          return;
        }
        var message = (result.body && result.body.error) ||
          "Live check failed (HTTP " + result.status + ").";
        checkFailed(mint, message);
      })
      .catch(function () {
        checkFailed(mint, "Live check unreachable — neither a local " +
          "server nor the hosted backend answered.");
      });
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var mint = input.value.trim();
    if (!MINT_RE.test(mint)) {
      showFormError("That does not look like a Solana mint address " +
        "(base58, 32–44 characters).");
      return;
    }
    hideFormError();
    try {
      history.replaceState(null, "", "?mint=" + encodeURIComponent(mint));
    } catch (e) { /* file:// etc. — shareable URL is best-effort */ }
    liveCheck(mint);
  });

  function loadSamples() {
    fetch("sample-checks.json")
      .then(function (resp) {
        if (!resp.ok) throw new Error("no samples");
        return resp.json();
      })
      .then(function (doc) {
        (doc.samples || []).forEach(function (sample) {
          samples[sample.mint] = {
            label: sample.label,
            captured_at: doc.captured_at,
            verdict: sample.verdict
          };
          var chip = document.createElement("button");
          chip.type = "button";
          chip.textContent = sample.label;
          chip.addEventListener("click", function () {
            hideNotice();
            hideFormError();
            input.value = sample.mint;
            renderVerdict(sample.verdict, "sample", doc.captured_at);
          });
          chipsBox.appendChild(chip);
        });
      })
      .catch(function () {
        chipsBox.innerHTML = "";
        showNotice("Sample verdicts could not be loaded. Live checks " +
          "above still work.");
      });
  }

  loadSamples();

  var params = new URLSearchParams(window.location.search);
  var initialMint = (params.get("mint") || "").trim();
  if (initialMint && MINT_RE.test(initialMint)) {
    input.value = initialMint;
    liveCheck(initialMint);
  }
})();
