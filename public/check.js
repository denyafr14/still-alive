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

  function ledgerRow(label, value) {
    return '<div class="ledger-row"><span class="ledger-label">' +
      esc(label) + '</span><span class="leader" aria-hidden="true"></span>' +
      '<span class="ledger-value">' + esc(value) + "</span></div>";
  }

  function fmtInt(value) {
    return value == null || isNaN(value) ? null
      : Math.round(value).toLocaleString("en-US");
  }

  function fmtChange(value) {
    if (value == null || isNaN(value)) return null;
    var sign = value > 0 ? "+" : "";
    var digits = Math.abs(value) < 0.1 && value !== 0 ? 2 : 1;
    return sign + value.toFixed(digits) + "%";
  }

  function fmtPct1(value) {
    return value == null || isNaN(value) ? null : value.toFixed(1) + "%";
  }

  function socialsLine(socials) {
    if (!socials) return "";
    var links = [];
    (socials.websites || []).forEach(function (url) {
      if (/^https?:\/\//.test(url)) {
        links.push('<a href="' + esc(url) + '" target="_blank" ' +
          'rel="noopener noreferrer">' +
          esc(url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")) +
          "</a>");
      }
    });
    if (/^[A-Za-z0-9_]{1,30}$/.test(socials.twitter_handle || "")) {
      links.push('<a href="https://x.com/' + esc(socials.twitter_handle) +
        '" target="_blank" rel="noopener noreferrer">X @' +
        esc(socials.twitter_handle) + "</a>");
    }
    if (/^[A-Za-z0-9_]{1,40}$/.test(socials.telegram_handle || "")) {
      links.push('<a href="https://t.me/' + esc(socials.telegram_handle) +
        '" target="_blank" rel="noopener noreferrer">Telegram @' +
        esc(socials.telegram_handle) + "</a>");
    }
    if (/^https?:\/\//.test(socials.discord_url || "")) {
      links.push('<a href="' + esc(socials.discord_url) +
        '" target="_blank" rel="noopener noreferrer">Discord</a>');
    }
    return links.length
      ? '<p class="socials-line">' + links.join(" · ") + "</p>" : "";
  }

  function obituaryText(v) {
    var token = v.token || {};
    var liq = v.liquidity || {};
    var name = token.name ||
      (v.status === "not-indexed" ? "Unknown token" : "Unnamed token");
    var lines = [];
    var head = name +
      (token.symbol ? " ($" + token.symbol + ")" : "") +
      " — " + v.status_label + ".";
    if (v.milestone) head += " " + v.milestone + ".";
    lines.push(head);
    var parts = [];
    if (liq.total_reserve_in_usd != null) {
      parts.push("Liquidity " + fmtUsd(liq.total_reserve_in_usd));
    }
    if (liq.volume_h24_usd != null) {
      parts.push("Volume 24h " + fmtUsd(liq.volume_h24_usd));
    }
    if (v.holders && v.holders.count != null) {
      parts.push("Holders " + fmtInt(v.holders.count));
    }
    if (v.holders && v.holders.top5_accounts_percentage != null) {
      parts.push("Top 5 accounts " +
        fmtPct1(v.holders.top5_accounts_percentage));
    }
    if (parts.length) lines.push(parts.join(" · "));
    var br = v.base_rates;
    if (br) {
      lines.push("Base rate: " +
        String(br.upper_bound_label).replace("≤", "at most") +
        " of ~" + Math.round(br.launched / 1000) +
        "k launchpad launches still had real liquidity at day 30.");
    }
    lines.push("Checked with Still Alive? " +
      "github.com/denyafr14/still-alive · Data by CoinGecko API");
    return lines.join("\n");
  }

  /* Accept a bare mint or a pasted link that contains one
   * (CoinGecko, Solscan, DexScreener URLs). */
  function extractMint(value) {
    var text = String(value || "").trim();
    if (MINT_RE.test(text)) return text;
    var matches = text.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) || [];
    for (var i = 0; i < matches.length; i++) {
      if (matches[i].length >= 40) return matches[i];
    }
    return matches.length ? matches[0] : "";
  }

  function fallbackCopy(text, done) {
    var area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      if (document.execCommand("copy")) done();
    } catch (e) { /* clipboard unavailable; leave button unchanged */ }
    area.remove();
  }

  function renderVerdict(v, mode, capturedAt) {
    var token = v.token || {};
    var liq = v.liquidity || {};
    var origin = v.origin;
    var launchpad = v.launchpad;
    var html = "";
    html += '<article class="verdict-card status-' + esc(v.status) + '">';

    if (mode === "sample") {
      html += '<p class="sample-banner">Sample, captured ' +
        esc(fmtDocTime(capturedAt)) + ". Paste a mint for a live check.</p>";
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
        '">copy</button>' +
      (MINT_RE.test(v.mint || "")
        ? '<a class="ext-link" target="_blank" rel="noopener noreferrer" ' +
          'href="https://dexscreener.com/solana/' + esc(v.mint) +
          '">DexScreener ↗</a>' +
          '<a class="ext-link" target="_blank" rel="noopener noreferrer" ' +
          'href="https://solscan.io/token/' + esc(v.mint) +
          '">Solscan ↗</a>'
        : "") +
      "</div>" +
      socialsLine(v.socials) +
      "</div></div>";

    if (v.status === "not-indexed") {
      html += '<p class="origin-line">No pools in the CoinGecko index.</p>';
    }

    var rows = [];
    function row(label, value) {
      if (value != null && value !== "") rows.push([label, value]);
    }
    var mainPool = liq.main_pool || {};
    var change = mainPool.price_change_percentage || {};
    var txns = mainPool.transactions_h24 || {};
    if (token.price_usd != null) row("Price", fmtPrice(token.price_usd));
    var changeParts = [];
    [["1h", change.h1], ["6h", change.h6], ["24h", change.h24]]
      .forEach(function (pair) {
        var f = fmtChange(pair[1]);
        if (f) changeParts.push(f + " " + pair[0]);
      });
    row("Price change, main pool", changeParts.join(" · "));
    if (token.market_cap_usd != null) {
      row("Market cap", fmtUsd(token.market_cap_usd));
    }
    if (token.fdv_usd != null) row("FDV", fmtUsd(token.fdv_usd));
    if (liq.total_reserve_in_usd != null) {
      row("Liquidity, total reserve", fmtUsd(liq.total_reserve_in_usd));
    }
    if (liq.volume_h24_usd != null) {
      row("Volume, 24h", fmtUsd(liq.volume_h24_usd));
    }
    if (liq.liquidity_to_mcap_percentage != null) {
      row("Liquidity / mcap",
        fmtPct1(liq.liquidity_to_mcap_percentage));
    }
    if (liq.volume_to_liquidity != null) {
      var vtl = liq.volume_to_liquidity;
      row("Volume / liquidity",
        (vtl >= 10 ? vtl.toFixed(1) : vtl.toFixed(2)) + "x");
    }
    if (txns.buys != null || txns.sells != null) {
      row("Buys / sells, 24h",
        (fmtInt(txns.buys) || "0") + " / " + (fmtInt(txns.sells) || "0"));
    }
    if (origin) {
      row("Origin", (origin.dex_label || origin.dex_id || "") +
        (origin.is_launchpad ? " (launchpad)" : ""));
      if (origin.age_days != null) {
        row("Age, oldest indexed pool", fmtAge(origin.age_days));
      }
    }
    if (launchpad) {
      if (launchpad.completed) {
        row("Graduation", "graduated" + (launchpad.completed_at
          ? " " + fmtTime(launchpad.completed_at).slice(0, 10) : ""));
      } else if (launchpad.graduation_percentage != null) {
        row("Graduation",
          Number(launchpad.graduation_percentage).toFixed(1) +
          "% to graduation");
      }
    }
    if (mainPool.dex_label || mainPool.dex_id) {
      var mainParts = [mainPool.dex_label || mainPool.dex_id];
      if (mainPool.reserve_in_usd != null) {
        mainParts.push(fmtUsd(mainPool.reserve_in_usd));
      }
      if (mainPool.reserve_share_percentage != null) {
        mainParts.push(fmtPct1(mainPool.reserve_share_percentage) +
          " of indexed reserve");
      }
      row("Main pool", mainParts.join(" · "));
    }
    if (liq.pools_returned) {
      row("Pools indexed", String(liq.pools_returned) +
        (origin && origin.pools_capped ? " (endpoint cap)" : ""));
    }
    if (v.holders && v.holders.count != null) {
      row("Holders", fmtInt(v.holders.count));
    }
    if (v.holders && v.holders.top5_accounts_percentage != null) {
      var top5Value = fmtPct1(v.holders.top5_accounts_percentage);
      if (v.holders.top1_accounts_percentage != null) {
        top5Value += " (largest " +
          fmtPct1(v.holders.top1_accounts_percentage) + ")";
      }
      row("Top 5 accounts", top5Value + " · incl. pool vaults");
    }
    if (v.holders && v.holders.top10_percentage != null) {
      row("Top 10 hold", fmtPct1(v.holders.top10_percentage));
    }
    var dist = v.holders && v.holders.distribution_percentage;
    if (dist) {
      var distParts = [];
      [["top 10", dist.top_10], ["11–20", dist["11_20"]],
       ["21–40", dist["21_40"]], ["rest", dist.rest]]
        .forEach(function (pair) {
          var f = fmtPct1(pair[1]);
          if (f) distParts.push(pair[0] + " " + f);
        });
      if (distParts.length > 1) row("Holder spread", distParts.join(" · "));
    }
    if (v.developer) {
      var devParts = [];
      if (v.developer.holding_percentage != null) {
        devParts.push(fmtPct1(v.developer.holding_percentage));
      }
      if (v.developer.address_short) devParts.push(v.developer.address_short);
      row("Developer holds", devParts.join(" · "));
    }
    if (v.gt_score) {
      row("GT score, CoinGecko's own",
        String(Math.round(v.gt_score.score)) + " / 100");
      var gt = v.gt_score.details;
      if (gt) {
        var gtParts = [];
        [["pool", gt.pool], ["trades", gt.transaction],
         ["creation", gt.creation], ["info", gt.info],
         ["holders", gt.holders]].forEach(function (pair) {
          if (pair[1] != null) {
            gtParts.push(pair[0] + " " + Math.round(pair[1]));
          }
        });
        if (gtParts.length) row("GT score parts", gtParts.join(" · "));
      }
    }
    if (rows.length) {
      html += '<div class="ledger">';
      rows.forEach(function (r) { html += ledgerRow(r[0], r[1]); });
      html += "</div>";
    }

    var topPools = liq.top_pools || [];
    if (topPools.length) {
      html += '<div class="biggest-pools"><h3>Biggest pools</h3>';
      topPools.forEach(function (pool) {
        var parts = [];
        if (pool.reserve_in_usd != null) {
          parts.push(fmtUsd(pool.reserve_in_usd));
        }
        if (pool.reserve_share_percentage != null) {
          parts.push(fmtPct1(pool.reserve_share_percentage) +
            " of indexed reserve");
        }
        html += ledgerRow(pool.dex_label || pool.dex_id || "Pool",
          parts.join(" · "));
      });
      html += "</div>";
    }

    html += '<div class="checklist"><h3>Checklist</h3>';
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
      html += '<div class="base-rates"><h3>Base rates</h3>' +
        '<p class="base-funnel"><span>~' +
        Number(br.launched).toLocaleString("en-US") + " launched</span>" +
        '<span class="arrow">→</span><span>~' +
        Number(br.still_indexed_at_day30).toLocaleString("en-US") +
        " still indexed, day 30</span>" +
        '<span class="arrow">→</span><span>≤ ~' +
        Number(br.with_real_liquidity_at_most).toLocaleString("en-US") +
        ' with real liquidity</span><span class="big">' +
        esc(br.upper_bound_label) + "</span></p>" +
        '<div class="table-wrap"><table class="base-table">' +
        "<thead><tr><th>Launchpad</th>" +
        '<th class="num">Passed / still indexed, day 30</th>' +
        "</tr></thead><tbody>";
      (br.per_launchpad_survivors_only || []).forEach(function (row) {
        html += "<tr><td>" + esc(row.label) +
          (row.note ? " (" + esc(row.note) + ")" : "") +
          '</td><td class="num">' + esc(row.passed) + " / " +
          esc(row.indexed) + "</td></tr>";
      });
      html += "</tbody></table></div>" +
        '<p class="base-caveat">' + esc(br.window) + ". " + esc(br.caveat) +
        "</p></div>";
    }

    html += '<div class="obituary-row">' +
      '<button type="button" class="copy-obituary-btn">Copy obituary' +
      "</button>" +
      '<a class="share-x-btn" target="_blank" rel="noopener noreferrer" ' +
      'href="https://twitter.com/intent/tweet?text=' +
      encodeURIComponent(obituaryText(v)) + '">Share on X</a></div>';
    html += '<div class="verdict-foot">' +
      '<form class="check-another" autocomplete="off">' +
      '<label for="check-another-input">Check another:</label>' +
      '<input id="check-another-input" class="mono" type="text" ' +
      'placeholder="Paste a mint…" spellcheck="false" ' +
      'autocapitalize="off" autocorrect="off" enterkeyhint="search">' +
      '<button type="submit">Check</button>' +
      '<span class="check-another-error hidden" role="alert"></span>' +
      "</form>" +
      '<div class="verdict-foot-meta">' +
      '<span class="attrib-line">Data by CoinGecko API</span>' +
      '<span class="checked-at">' +
      (mode === "sample" ? "sample captured " + esc(fmtDocTime(capturedAt))
                         : "checked " + esc(fmtDocTime(v.checked_at))) +
      "</span></div></div>";
    html += "</article>";

    cardBox.innerHTML = html;
    section.classList.remove("hidden");
    var obitBtn = cardBox.querySelector(".copy-obituary-btn");
    if (obitBtn) {
      obitBtn.addEventListener("click", function () {
        var text = obituaryText(v);
        function done() {
          obitBtn.textContent = "Copied";
          setTimeout(function () {
            obitBtn.textContent = "Copy obituary";
          }, 1600);
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () {
            fallbackCopy(text, done);
          });
        } else {
          fallbackCopy(text, done);
        }
      });
    }
    var anotherForm = cardBox.querySelector(".check-another");
    if (anotherForm) {
      anotherForm.addEventListener("submit", function (event) {
        event.preventDefault();
        var anotherInput = anotherForm.querySelector("input");
        var anotherError =
          anotherForm.querySelector(".check-another-error");
        var mint = extractMint(anotherInput.value);
        if (!MINT_RE.test(mint)) {
          anotherError.textContent =
            "Not a Solana mint address (base58, 32–44 characters).";
          anotherError.classList.remove("hidden");
          return;
        }
        anotherError.classList.add("hidden");
        input.value = mint;
        try {
          history.replaceState(null, "",
            "?mint=" + encodeURIComponent(mint));
        } catch (e) { /* shareable URL is best-effort */ }
        liveCheck(mint);
        section.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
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
    markScrollableTables(cardBox);
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /* Fade the right edge of a wide table while columns wait off-screen. */
  function markScrollableTables(root) {
    (root || document).querySelectorAll(".table-wrap")
      .forEach(function (wrap) {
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
  window.addEventListener("resize", function () {
    markScrollableTables(document);
  });

  var loadingTimer = null;
  function renderLoading(mint) {
    cardBox.innerHTML = '<div class="loading-card">' +
      '<span class="loading-text">examining the body…</span> ' +
      '<span class="mono">' + esc(shortMint(mint)) + "</span></div>";
    section.classList.remove("hidden");
    clearTimeout(loadingTimer);
    loadingTimer = setTimeout(function () {
      var el = cardBox.querySelector(".loading-text");
      if (el) el.textContent = "still waiting on CoinGecko…";
    }, 8000);
  }
  function stopLoadingTimer() { clearTimeout(loadingTimer); }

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
      showNotice(message + " Showing the sample instead.");
      renderVerdict(samples[mint].verdict, "sample",
        samples[mint].captured_at);
    } else {
      section.classList.add("hidden");
      showNotice(message);
    }
  }

  /* Same-origin first: a local server.py run with its own key wins.
   * Static hosting (404 / network error) or a keyless local server
   * (503) falls back to the hosted backend, which checks any mint. */
  function fetchVerdict(mint) {
    return fetchCheck("", mint)
      .then(function (result) {
        if (isVerdict(result)) return result;
        if (result.status === 404 || result.status === 503) {
          return fetchCheck(LIVE_BACKEND, mint);
        }
        return result;
      }, function () {
        return fetchCheck(LIVE_BACKEND, mint);
      });
  }

  function liveCheck(mint) {
    hideNotice();
    hideFormError();
    setBusy(true);
    renderLoading(mint);
    fetchVerdict(mint)
      .then(function (result) {
        stopLoadingTimer();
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
        stopLoadingTimer();
        checkFailed(mint, "Live check unreachable. Try again in a minute.");
      });
  }

  /* ---------- Batch check: one at a time, limit shown up front ---- */
  var batchToggle = document.getElementById("batch-toggle");
  var batchBox = document.getElementById("batch-box");
  var batchInput = document.getElementById("batch-input");
  var batchButton = document.getElementById("batch-button");
  var singleRow = document.getElementById("single-row");
  var batchProgress = document.getElementById("batch-progress");
  var batchResults = document.getElementById("batch-results");
  var batchMode = false;
  var BATCH_MAX = 20;
  var BATCH_DELAY_MS = 400;

  if (batchToggle) {
    batchToggle.addEventListener("click", function () {
      batchMode = !batchMode;
      batchBox.classList.toggle("hidden", !batchMode);
      singleRow.classList.toggle("hidden", batchMode);
      batchToggle.textContent = batchMode
        ? "Check one mint instead" : "Check several mints at once";
      (batchMode ? batchInput : input).focus();
    });
  }

  function batchRowHtml(v, mode) {
    var token = v.token || {};
    var liq = v.liquidity || {};
    var figs = [];
    if (liq.total_reserve_in_usd != null) {
      figs.push("Liquidity " + fmtUsd(liq.total_reserve_in_usd));
    }
    if (v.holders && v.holders.count != null) {
      figs.push("Holders " + fmtInt(v.holders.count));
    }
    if (mode === "sample") figs.push("sample");
    return '<span class="b-name">' +
      esc(token.name || (v.status === "not-indexed"
        ? "Unknown token" : "Unnamed token")) + "</span>" +
      (token.symbol ? '<span class="b-sym">' + esc(token.symbol) +
        "</span>" : "") +
      '<span class="b-status">' + esc(v.status_label) + "</span>" +
      (figs.length ? '<span class="b-figs">' + esc(figs.join(" · ")) +
        "</span>" : "");
  }

  function runBatch(mints, opts) {
    opts = opts || {};
    hideNotice();
    hideFormError();
    batchResults.innerHTML = "";
    batchButton.disabled = true;
    batchButton.textContent = "Checking…";
    var done = 0;
    var counts = { alive: 0, dying: 0, dead: 0, "not-indexed": 0,
                   failed: 0 };
    function progress() {
      batchProgress.textContent = done < mints.length
        ? "checking " + (done + 1) + "/" + mints.length + "…"
        : "Checked " + mints.length + " mints. Tap a row for the " +
          "full verdict.";
      batchProgress.classList.remove("hidden");
    }
    function next(index) {
      if (index >= mints.length) {
        batchButton.disabled = false;
        batchButton.textContent = "Check all";
        progress();
        if (opts.onDone) opts.onDone(counts);
        return;
      }
      progress();
      var mint = mints[index];
      fetchVerdict(mint)
        .then(function (result) {
          if (isVerdict(result)) {
            return { verdict: result.body, mode: "live" };
          }
          throw new Error("failed");
        })
        .catch(function () {
          if (samples[mint]) {
            return { verdict: samples[mint].verdict, mode: "sample",
                     capturedAt: samples[mint].captured_at };
          }
          return null;
        })
        .then(function (entry) {
          done += 1;
          if (entry && counts[entry.verdict.status] != null) {
            counts[entry.verdict.status] += 1;
          } else if (!entry) {
            counts.failed += 1;
          }
          if (entry) {
            var rowBtn = document.createElement("button");
            rowBtn.type = "button";
            rowBtn.className = "batch-row status-" + entry.verdict.status;
            rowBtn.innerHTML = batchRowHtml(entry.verdict, entry.mode);
            rowBtn.addEventListener("click", function () {
              input.value = mint;
              renderVerdict(entry.verdict, entry.mode, entry.capturedAt);
            });
            batchResults.appendChild(rowBtn);
          } else {
            var rowDiv = document.createElement("div");
            rowDiv.className = "batch-row batch-row-static";
            rowDiv.innerHTML = '<span class="b-name mono">' +
              esc(shortMint(mint)) + '</span>' +
              '<span class="b-status">CHECK FAILED</span>' +
              '<span class="b-figs">No verdict came back. ' +
              "Try it on its own in a minute.</span>";
            batchResults.appendChild(rowDiv);
          }
          setTimeout(function () { next(index + 1); }, BATCH_DELAY_MS);
        });
    }
    next(0);
  }

  function submitBatch() {
    var lines = batchInput.value.split(/\n+/);
    var mints = [];
    var invalid = 0;
    lines.forEach(function (line) {
      if (!line.trim()) return;
      var mint = extractMint(line);
      if (MINT_RE.test(mint)) {
        if (mints.indexOf(mint) === -1) mints.push(mint);
      } else {
        invalid += 1;
      }
    });
    if (!mints.length) {
      showFormError("No mint addresses found. One per line.");
      return;
    }
    var notes = [];
    if (mints.length > BATCH_MAX) {
      notes.push("Only the first " + BATCH_MAX + " are checked " +
        "(limit: 20 checks a minute).");
      mints = mints.slice(0, BATCH_MAX);
    }
    if (invalid) {
      notes.push(invalid + (invalid === 1 ? " line was" : " lines were") +
        " not a mint address and skipped.");
    }
    if (notes.length) showNotice(notes.join(" "));
    runBatch(mints);
  }

  /* ---------- Wallet scan: read-only connect, public key only ----
   * Connecting reads the wallet's public key and nothing else. There
   * is no signing call anywhere in this file; holdings are read from
   * the chain by the backend (/api/wallet) and fed into batch check. */
  var walletButton = document.getElementById("wallet-button");
  var walletState = document.getElementById("wallet-state");
  var walletSummary = document.getElementById("wallet-summary");
  var walletProvider = null;
  var walletOwner = null;

  function detectWallet() {
    if (window.phantom && window.phantom.solana) {
      return window.phantom.solana;
    }
    if (window.solana && window.solana.isPhantom) return window.solana;
    if (window.solflare && window.solflare.isSolflare) {
      return window.solflare;
    }
    return null;
  }

  function fetchWallet(base, owner) {
    return fetch(base + "/api/wallet?owner=" + encodeURIComponent(owner))
      .then(function (resp) {
        return resp.json().catch(function () { return {}; })
          .then(function (body) {
            return { status: resp.status, body: body };
          });
      });
  }

  /* Holdings are read from the public Solana RPC in the visitor's own
   * browser first: the RPC answers browser IPs but blocks datacenter
   * egress (403 from the hosted backend, observed 13 Dec 2026). The
   * backend /api/wallet stays as fallback (it works in local runs).
   * Sequential single calls: batching this method trips the public
   * endpoint's per-method rate limit. */
  var WALLET_RPC_ENDPOINTS = [
    "https://api.mainnet-beta.solana.com",
    "https://api.mainnet.solana.com"
  ];
  var TOKEN_PROGRAMS = [
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
  ];

  function fetchWalletRpc(owner) {
    var byMint = {};
    function oneProgram(index) {
      if (index >= TOKEN_PROGRAMS.length) {
        var tokens = Object.keys(byMint).map(function (mint) {
          return byMint[mint];
        }).sort(function (a, b) { return b.amount_ui - a.amount_ui; });
        return Promise.resolve({
          status: 200,
          body: { owner: owner, count: tokens.length,
                  tokens: tokens.slice(0, 50) }
        });
      }
      function tryEndpoint(ei) {
        if (ei >= WALLET_RPC_ENDPOINTS.length) {
          return Promise.reject(new Error("rpc unavailable"));
        }
        return fetch(WALLET_RPC_ENDPOINTS[ei], {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner",
            params: [owner, { programId: TOKEN_PROGRAMS[index] },
                     { encoding: "jsonParsed" }]
          })
        }).then(function (resp) {
          if (!resp.ok) throw new Error("rpc http " + resp.status);
          return resp.json();
        }).then(function (reply) {
          if (!reply || reply.error || !reply.result ||
              !Array.isArray(reply.result.value)) {
            throw new Error("rpc error");
          }
          reply.result.value.forEach(function (entry) {
            var info = entry && entry.account && entry.account.data &&
              entry.account.data.parsed &&
              entry.account.data.parsed.info;
            if (!info || typeof info.mint !== "string") return;
            var ta = info.tokenAmount || {};
            var amount = ta.uiAmount;
            if (amount == null && ta.amount != null &&
                ta.decimals != null) {
              amount = Number(ta.amount) / Math.pow(10, ta.decimals);
            }
            if (!amount || amount <= 0) return;
            if (byMint[info.mint]) {
              byMint[info.mint].amount_ui += amount;
            } else {
              byMint[info.mint] = { mint: info.mint, amount_ui: amount,
                                    decimals: ta.decimals };
            }
          });
          return new Promise(function (resolve) {
            setTimeout(resolve, 600);
          }).then(function () { return oneProgram(index + 1); });
        }).catch(function () { return tryEndpoint(ei + 1); });
      }
      return tryEndpoint(0);
    }
    return oneProgram(0);
  }

  function scanWallet(owner) {
    walletSummary.classList.add("hidden");
    batchProgress.textContent = "reading wallet…";
    batchProgress.classList.remove("hidden");
    fetchWalletRpc(owner)
      .catch(function () {
        return fetchWallet("", owner).then(function (result) {
          if (result.status === 200 && result.body.tokens) return result;
          return fetchWallet(LIVE_BACKEND, owner);
        }, function () {
          return fetchWallet(LIVE_BACKEND, owner);
        });
      })
      .then(function (result) {
        if (result.status !== 200 || !result.body.tokens) {
          batchProgress.classList.add("hidden");
          showNotice((result.body && result.body.error) ||
            "Could not read that wallet. Try again in a minute.");
          return;
        }
        var total = result.body.count;
        var mints = result.body.tokens.map(function (t) { return t.mint; });
        if (!mints.length) {
          batchProgress.classList.add("hidden");
          showNotice("No tokens in this wallet. Paste a mint above " +
            "to check one by hand.");
          return;
        }
        if (total > BATCH_MAX) {
          showNotice("This wallet holds " + total + " tokens. " +
            "Checking the first " + BATCH_MAX + " (limit: 20 checks " +
            "a minute).");
          mints = mints.slice(0, BATCH_MAX);
        }
        runBatch(mints, {
          onDone: function (counts) {
            var line = total + (total === 1 ? " token" : " tokens") +
              " in this wallet · " + counts.alive + " alive · " +
              counts.dying + " dying · " + counts.dead + " dead · " +
              counts["not-indexed"] + " not indexed";
            if (counts.failed) {
              line += " · " + counts.failed + " check failed";
            }
            if (total > mints.length) {
              line += " (first " + mints.length + " checked)";
            }
            walletSummary.textContent = line;
            walletSummary.classList.remove("hidden");
          }
        });
      })
      .catch(function () {
        batchProgress.classList.add("hidden");
        showNotice("Wallet scan unreachable. Try again in a minute.");
      });
  }

  function setWalletUi() {
    if (walletOwner) {
      walletButton.textContent = "Disconnect";
      walletState.textContent = shortMint(walletOwner) + " connected";
      walletState.classList.remove("hidden");
    } else {
      walletButton.textContent = "Connect wallet";
      walletState.classList.add("hidden");
    }
  }

  if (walletButton) {
    walletButton.addEventListener("click", function () {
      hideNotice();
      hideFormError();
      if (walletOwner) {
        if (walletProvider && walletProvider.disconnect) {
          try { walletProvider.disconnect(); } catch (e) { /* local only */ }
        }
        walletProvider = null;
        walletOwner = null;
        walletSummary.classList.add("hidden");
        setWalletUi();
        return;
      }
      var provider = detectWallet();
      if (!provider || !provider.connect) {
        showNotice("No Solana wallet found in this browser. " +
          "Paste a mint above instead — that works without a wallet.");
        return;
      }
      walletButton.disabled = true;
      walletButton.textContent = "Connecting…";
      provider.connect()
        .then(function (resp) {
          var pubkey = (resp && resp.publicKey) || provider.publicKey;
          var owner = pubkey && pubkey.toString();
          if (!owner || !MINT_RE.test(owner)) {
            throw new Error("no public key");
          }
          walletProvider = provider;
          walletOwner = owner;
          walletButton.disabled = false;
          setWalletUi();
          scanWallet(owner);
        })
        .catch(function () {
          walletButton.disabled = false;
          setWalletUi();
          showNotice("Wallet connection declined. " +
            "Paste a mint above instead.");
        });
    });
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (batchMode) { submitBatch(); return; }
    var mint = extractMint(input.value);
    if (!MINT_RE.test(mint)) {
      showFormError("Not a Solana mint address (base58, 32–44 characters).");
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
        showNotice("Samples failed to load. Live checks still work.");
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
