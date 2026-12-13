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

  /* Socials: render every link the data carries, not just X.
   * CoinGecko info provides websites[], twitter_handle,
   * telegram_handle, discord_url, farcaster_url, zora_url today;
   * iteration is generic so any future *_url / *_handle field
   * (github, medium, reddit, ...) renders without a code change.
   * Only http/https links survive; bare handles/domains are
   * normalized where the destination is unambiguous. */
  var SOCIAL_LABELS = {
    websites: "Website", website: "Website", website_url: "Website",
    twitter_handle: "X", twitter_url: "X", x_handle: "X", x_url: "X",
    telegram_handle: "Telegram", telegram_url: "Telegram",
    discord_url: "Discord", github_url: "GitHub",
    farcaster_url: "Farcaster", zora_url: "Zora",
    medium_url: "Medium", medium_handle: "Medium",
    reddit_url: "Reddit", reddit_handle: "Reddit",
    youtube_url: "YouTube", youtube_handle: "YouTube",
    tiktok_url: "TikTok", tiktok_handle: "TikTok",
    instagram_url: "Instagram", instagram_handle: "Instagram",
    linkedin_url: "LinkedIn", github_handle: "GitHub",
    farcaster_handle: "Farcaster",
    facebook_url: "Facebook", twitch_url: "Twitch",
    substack_url: "Substack", mirror_url: "Mirror",
    docs_url: "Docs", blog_url: "Blog"
  };
  var SOCIAL_HANDLE_BASES = {
    twitter_handle: "https://x.com/", x_handle: "https://x.com/",
    telegram_handle: "https://t.me/",
    github_handle: "https://github.com/",
    instagram_handle: "https://instagram.com/",
    tiktok_handle: "https://tiktok.com/@",
    youtube_handle: "https://youtube.com/@",
    reddit_handle: "https://reddit.com/u/",
    medium_handle: "https://medium.com/@",
    farcaster_handle: "https://warpcast.com/"
  };
  var SOCIAL_ORDER = ["websites", "website", "website_url",
    "twitter_handle", "twitter_url", "x_handle", "x_url",
    "telegram_handle", "telegram_url", "discord_url",
    "github_url", "github_handle"];

  function socialLabel(key) {
    if (SOCIAL_LABELS[key]) return SOCIAL_LABELS[key];
    return key.replace(/_(url|handle|link)$/, "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  function socialUrl(key, value) {
    if (typeof value !== "string") return null;
    var v = value.trim();
    if (!v || /\s/.test(v)) return null;
    if (/^https?:\/\//i.test(v)) return v;
    var handle = v.replace(/^@/, "");
    if (SOCIAL_HANDLE_BASES[key] &&
        /^[A-Za-z0-9_.-]{1,64}$/.test(handle)) {
      return SOCIAL_HANDLE_BASES[key] + handle;
    }
    if (/^(www\.)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(\/\S*)?$/.test(v)) {
      return "https://" + v;
    }
    return null;
  }

  function socialsLine(socials) {
    if (!socials || typeof socials !== "object") return "";
    var entries = [];
    Object.keys(socials).forEach(function (key) {
      var value = socials[key];
      var values = Array.isArray(value) ? value : [value];
      values.forEach(function (item) {
        var url = socialUrl(key, item);
        if (!url) return;
        var label = socialLabel(key);
        if ((key === "twitter_handle" || key === "x_handle" ||
             key === "telegram_handle") &&
            typeof item === "string" && !/[/.]/.test(item)) {
          label += " @" + item.replace(/^@/, "");
        }
        if (key === "websites" || key === "website" ||
            key === "website_url") {
          label = url.replace(/^https?:\/\/(www\.)?/, "")
            .replace(/\/$/, "");
        }
        entries.push({ key: key, url: url, label: label });
      });
    });
    var seen = {};
    entries = entries.filter(function (e) {
      if (seen[e.url]) return false;
      seen[e.url] = true;
      return true;
    });
    entries.sort(function (a, b) {
      var ia = SOCIAL_ORDER.indexOf(a.key);
      var ib = SOCIAL_ORDER.indexOf(b.key);
      if (ia !== -1 || ib !== -1) {
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      }
      return a.label.localeCompare(b.label);
    });
    if (!entries.length) return "";
    return '<p class="socials-line">' + entries.map(function (e) {
      return '<a href="' + esc(e.url) + '" target="_blank" ' +
        'rel="noopener noreferrer">' + esc(e.label) + "</a>";
    }).join(" \u00b7 ") + "</p>";
  }

  /* Token image with monogram fallback: the letter sits behind the
   * image, so a missing or broken image never shows a broken icon. */
  function tokenAvatarHtml(token, small) {
    var letter = ((token.symbol || token.name || "?") + "")
      .trim().charAt(0).toUpperCase() || "?";
    var html = '<span class="token-avatar' + (small ? " small" : "") +
      '" aria-hidden="true"><span class="token-monogram">' +
      esc(letter) + "</span>";
    if (token.image_url && /^https?:\/\//.test(token.image_url)) {
      html += '<img class="token-img" src="' + esc(token.image_url) +
        '" alt="" referrerpolicy="no-referrer" ' +
        'onerror="this.remove()">';
    }
    return html + "</span>";
  }

  /* Cause of death: one deterministic line from the verdict data, in
   * priority order. Exact values only; no invented last-trade times. */
  function causeOfDeath(v) {
    var liq = v.liquidity || {};
    var reserve = liq.total_reserve_in_usd;
    var volume = liq.volume_h24_usd;
    var lp = v.launchpad;
    if (v.status === "not-indexed") {
      return "No indexed pool. If it ever traded, the record is gone.";
    }
    if (v.status !== "alive" && lp && lp.completed !== true &&
        lp.graduation_percentage != null &&
        lp.graduation_percentage < 100) {
      return "Never graduated. Bonding curve stalled at " +
        fmtPct1(lp.graduation_percentage) + ".";
    }
    if (v.status === "dead") {
      return reserve != null
        ? "Liquidity drained to " + fmtUsd(reserve) + "."
        : "Liquidity gone.";
    }
    if (v.status === "dying" && (volume == null || volume === 0)) {
      return reserve != null
        ? "Volume stopped. " + fmtUsd(reserve) +
          " still parked in the pool."
        : "Volume stopped.";
    }
    if (v.status === "dying") {
      return reserve != null
        ? "Liquidity thinning: " + fmtUsd(reserve) + " left."
        : "Liquidity thinning.";
    }
    if (v.status === "alive") {
      var bits = [];
      if (reserve != null) bits.push(fmtUsd(reserve) + " reserve");
      if (volume != null) bits.push(fmtUsd(volume) + " volume in 24h");
      return bits.length ? "Still trading: " + bits.join(", ") + "."
                         : "Still trading.";
    }
    return "";
  }

  /* Age context from measured indexed-pool decay (DECAY.md, measured
   * 4 Dec 2026): share of launches still indexed at 7-14d was
   * Pump.fun ~100%, Meteora DBC ~11%, Raydium LaunchLab ~18%; at
   * 30-37d it was ~0.5% / ~0.35% / ~3%. Day-30 alive upper bound
   * ≤ ~0.07% comes from the cohort base rates. Survivors-only pass
   * rates are never used here. Returns {line, basis} or null. */
  var INDEXED_7_14 = { "meteora-dbc": 11, "raydium-launchlab": 18 };
  var DEX_NAMES = { "pump-fun": "Pump.fun", "meteora-dbc": "Meteora DBC",
                    "raydium-launchlab": "Raydium LaunchLab" };
  function ageContext(v) {
    var basis = "Age context: indexed-pool decay measured 4 Dec 2026; " +
      "day-30 bound from the October cohort.";
    if (v.status === "not-indexed") {
      return { line: "By day 30, over 97% of launchpad launches are " +
                     "gone from the index.", basis: basis };
    }
    var origin = v.origin || {};
    var age = origin.age_days;
    if (age == null) return null;
    var day = Math.floor(age);
    var dex = origin.dex_id;
    if (v.status === "alive" && age >= 30) {
      return { line: origin.is_launchpad
        ? "In the ≤ ~0.07% of launchpad launches still alive at day 30."
        : "Still alive past day 30. At most ~0.07% of launchpad " +
          "launches get there.", basis: basis };
    }
    if (v.status === "alive" && age >= 7) {
      if (INDEXED_7_14[dex] != null) {
        return { line: "Alive at day " + day + ". Only about " +
          INDEXED_7_14[dex] + "% of " + DEX_NAMES[dex] +
          " launches are still indexed at 7–14 days.", basis: basis };
      }
      if (dex === "pump-fun") {
        return { line: "Alive at day " + day + ". Pump.fun pools " +
          "mostly stay indexed to day 14; the cliff comes before " +
          "day 30.", basis: basis };
      }
      return { line: "Alive past day 7. Most launchpad tokens are " +
                     "gone from the index within weeks.", basis: basis };
    }
    if (v.status === "alive") {
      return { line: "Alive, but untested. Most launchpad tokens " +
                     "die within the month.", basis: basis };
    }
    if (age >= 30) {
      return { line: "At day " + day + " without real liquidity. " +
        "At most ~0.07% of launchpad launches are alive at day 30.",
        basis: basis };
    }
    if (age >= 7 && INDEXED_7_14[dex] != null) {
      return { line: "Fading at day " + day + ". About " +
        (100 - INDEXED_7_14[dex]) + "% of " + DEX_NAMES[dex] +
        " launches are gone from the index by 7–14 days.",
        basis: basis };
    }
    if (age >= 7 && dex === "pump-fun") {
      return { line: "Fading at day " + day + ", before the " +
        "day-14-to-30 cliff that removes most Pump.fun pools from " +
        "the index.", basis: basis };
    }
    return { line: (age < 1 ? "Gone within a day. "
                            : "Gone by day " + day + ". ") +
      "Most launchpad tokens are gone from the index within weeks.",
      basis: basis };
  }


  /* Exit test: read-only Jupiter quote simulation. Selling ~$100
   * (and ~$10 when the impact is material) into USDC, quote only —
   * no swap transaction is ever built, signed, or sent. Jupiter's
   * lite API echoes the request Origin (verified 13 Dec 2026), so
   * the browser calls it directly; no backend proxy needed.
   * priceImpactPct is a fraction: 0.01 means 1%. */
  var USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  var EXIT_UNAVAILABLE =
    "Exit test: Jupiter quote unavailable right now.";
  var EXIT_NO_ROUTE = "Exit test: no Jupiter route out. " +
    "Buying is easy; selling is another matter.";

  function fetchJsonTimeout(url, options, ms) {
    var ctrl = ("AbortController" in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, ms) : null;
    var opts = options || {};
    if (ctrl) opts.signal = ctrl.signal;
    return fetch(url, opts).then(function (resp) {
      if (timer) clearTimeout(timer);
      return resp.json().catch(function () { return null; })
        .then(function (body) { return { status: resp.status, body: body }; });
    }, function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }

  function fmtImpact(fraction) {
    var pct = fraction * 100;
    if (pct < 0.01) return "under 0.01%";
    if (pct < 1) return pct.toFixed(2).replace(/0$/, "") + "%";
    if (pct < 10) return pct.toFixed(1) + "%";
    return Math.round(pct) + "%";
  }

  function jupiterQuote(mint, amountBaseUnits, isRetry) {
    var url = "https://lite-api.jup.ag/swap/v1/quote?inputMint=" +
      encodeURIComponent(mint) + "&outputMint=" + USDC_MINT +
      "&amount=" + amountBaseUnits + "&slippageBps=1000";
    return fetchJsonTimeout(url, {}, 12000).then(function (r) {
      if (r.status === 429 && !isRetry) {
        return new Promise(function (resolve) {
          setTimeout(resolve, 2500);
        }).then(function () {
          return jupiterQuote(mint, amountBaseUnits, true);
        });
      }
      var body = r.body || {};
      if (r.status === 200 && body.outAmount != null) {
        return { kind: "ok",
                 impact: parseFloat(body.priceImpactPct) || 0,
                 outUsd: Number(body.outAmount) / 1e6 };
      }
      var code = body.errorCode || "";
      var msg = String(body.error || "");
      if (r.status === 400 &&
          (code === "TOKEN_NOT_TRADABLE" ||
           code === "NO_ROUTES_FOUND" ||
           /not tradable|no route|could not find/i.test(msg))) {
        return { kind: "no-route" };
      }
      return { kind: "unavailable" }; // 429, other 400s, 5xx
    }).catch(function () { return { kind: "unavailable" }; });
  }

  /* Decimals from the public Solana RPC (browser-direct, same
   * endpoints as the wallet scan); Jupiter's token search is the
   * fallback and can also supply a price when the verdict has none. */
  function rpcDecimals(mint) {
    var endpoints = ["https://api.mainnet-beta.solana.com",
                     "https://api.mainnet.solana.com"];
    function attempt(i) {
      if (i >= endpoints.length) return Promise.resolve(null);
      return fetchJsonTimeout(endpoints[i], {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1,
          method: "getTokenSupply", params: [mint] })
      }, 10000).then(function (r) {
        var value = r.body && r.body.result && r.body.result.value;
        var dec = value && value.decimals;
        if (r.status === 200 && Number.isInteger(dec) &&
            dec >= 0 && dec <= 18) return dec;
        return attempt(i + 1);
      }).catch(function () { return attempt(i + 1); });
    }
    return attempt(0);
  }

  function jupiterTokenMeta(mint) {
    return fetchJsonTimeout(
      "https://lite-api.jup.ag/tokens/v2/search?query=" +
        encodeURIComponent(mint), {}, 12000)
      .then(function (r) {
        if (r.status !== 200 || !Array.isArray(r.body)) return null;
        for (var i = 0; i < r.body.length; i++) {
          if (r.body[i] && r.body[i].id === mint) {
            return { decimals: r.body[i].decimals,
                     price: r.body[i].usdPrice };
          }
        }
        return null;
      }).catch(function () { return null; });
  }

  function exitAmount(usd, price, decimals) {
    var amount = usd / price * Math.pow(10, decimals);
    if (!isFinite(amount) || amount < 1) return null;
    return amount.toFixed(0);
  }

  /* Resolves to the exit-test line; never rejects, never blocks the
   * verdict. When no price is known the $ sizing is impossible, so a
   * one-token quote still distinguishes "no route out" (a real
   * answer) from a plain unavailable. */
  function runExitTest(v) {
    var mint = v.mint;
    var price = v.token && v.token.price_usd;
    return rpcDecimals(mint).then(function (decimals) {
      if (decimals != null && price > 0) {
        return { decimals: decimals, price: price };
      }
      return jupiterTokenMeta(mint).then(function (meta) {
        return {
          decimals: decimals != null ? decimals
            : (meta && Number.isInteger(meta.decimals)
               ? meta.decimals : null),
          price: price > 0 ? price
            : (meta && meta.price > 0 ? meta.price : null)
        };
      });
    }).then(function (meta) {
      if (meta.decimals == null) return EXIT_UNAVAILABLE;
      if (!(meta.price > 0)) {
        var oneToken = Math.pow(10, meta.decimals).toFixed(0);
        return jupiterQuote(mint, oneToken).then(function (q) {
          return q.kind === "no-route" ? EXIT_NO_ROUTE
                                       : EXIT_UNAVAILABLE;
        });
      }
      var amount100 = exitAmount(100, meta.price, meta.decimals);
      if (!amount100) return EXIT_UNAVAILABLE;
      return jupiterQuote(mint, amount100).then(function (q100) {
        if (q100.kind === "no-route") return EXIT_NO_ROUTE;
        if (q100.kind !== "ok") return EXIT_UNAVAILABLE;
        if (q100.impact >= 0.99 || q100.outUsd < 1) {
          return "Exit test: selling ~$100 returns about " +
            fmtUsd(q100.outUsd) +
            ". There is effectively no way out.";
        }
        var line = "Exit test: selling ~$100 moves the price " +
          fmtImpact(q100.impact) + ".";
        if (q100.impact < 0.001) return line; // under 0.1%: $10 adds nothing
        var amount10 = exitAmount(10, meta.price, meta.decimals);
        if (!amount10) return line;
        return jupiterQuote(mint, amount10).then(function (q10) {
          if (q10.kind === "ok" &&
              Math.abs(q10.impact - q100.impact) > 0.0001) {
            line += " Selling ~$10: " + fmtImpact(q10.impact) + ".";
          }
          return line;
        });
      });
    }).catch(function () { return EXIT_UNAVAILABLE; });
  }

  function obituaryText(v, opts) {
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
    var statsIndex = -1;
    if (parts.length) { statsIndex = lines.length;
                        lines.push(parts.join(" · ")); }
    var cause = causeOfDeath(v);
    if (cause) lines.push(cause);
    if (v._exitLine) lines.push(v._exitLine);
    var ageCtx = ageContext(v);
    var ageIndex = -1;
    if (ageCtx) { ageIndex = lines.length; lines.push(ageCtx.line); }
    var br = v.base_rates;
    var baseIndex = -1;
    if (br) {
      baseIndex = lines.length;
      lines.push("Base rate: " +
        String(br.upper_bound_label).replace("≤", "at most") +
        " of ~" + Math.round(br.launched / 1000) +
        "k launchpad launches still had real liquidity at day 30.");
    }
    lines.push("Checked with Still Alive? " +
      "github.com/denyafr14/still-alive · Data by CoinGecko API");
    var text = lines.join("\n");
    if (opts && opts.share && text.length > 280) {
      // Keep cause and exit test; drop age context, then base rate.
      var trimmed = lines.slice();
      if (ageIndex >= 0) trimmed.splice(ageIndex, 1);
      text = trimmed.join("\n");
      if (text.length > 280 && baseIndex >= 0) {
        trimmed.splice(ageIndex >= 0 ? baseIndex - 1 : baseIndex, 1);
        text = trimmed.join("\n");
      }
      if (text.length > 280 && statsIndex >= 0) {
        trimmed.splice(statsIndex, 1);
        text = trimmed.join("\n");
      }
    }
    return text;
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

  /* Death certificate image: 1200x630 canvas, paper/ink obituary
   * style, vanilla canvas only. Shares as a file where the platform
   * supports it, otherwise downloads. */
  function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
    var words = String(text).split(/\s+/);
    var line = "";
    words.forEach(function (word) {
      var trial = line ? line + " " + word : word;
      if (ctx.measureText(trial).width > maxWidth && line) {
        ctx.fillText(line, x, y);
        y += lineHeight;
        line = word;
      } else {
        line = trial;
      }
    });
    if (line) { ctx.fillText(line, x, y); y += lineHeight; }
    return y;
  }

  function downloadCertificate(v, btn) {
    var token = v.token || {};
    var name = token.name ||
      (v.status === "not-indexed" ? "Unknown token" : "Unnamed token");
    var symbol = token.symbol || "token";
    var stampColor = { alive: "#1E6B3A", dying: "#96600A",
                       dead: "#A4261B", "not-indexed": "#5E5747" }[v.status]
                     || "#221D14";
    function draw() {
      var canvas = document.createElement("canvas");
      canvas.width = 1200;
      canvas.height = 630;
      var ctx = canvas.getContext("2d");
      var serif = "Fraunces, Georgia, serif";
      var mono = "'IBM Plex Mono', ui-monospace, monospace";
      var type = "'Special Elite', 'Courier New', monospace";
      ctx.fillStyle = "#F3EBD8";
      ctx.fillRect(0, 0, 1200, 630);
      ctx.strokeStyle = "#221D14";
      ctx.lineWidth = 3;
      ctx.strokeRect(28, 28, 1144, 574);
      ctx.lineWidth = 1;
      ctx.strokeRect(40, 40, 1120, 550);
      ctx.fillStyle = "#221D14";
      ctx.textBaseline = "alphabetic";
      ctx.font = "24px " + type;
      ctx.fillText("STILL ALIVE? — THE TOKEN OBITUARIES", 72, 96);
      var filed = fmtDocDate(v.checked_at || new Date().toISOString());
      ctx.textAlign = "right";
      ctx.fillText(filed, 1128, 96);
      ctx.textAlign = "left";
      ctx.fillRect(72, 116, 1056, 2);
      ctx.font = "700 76px " + serif;
      var title = name.length > 26 ? name.slice(0, 25) + "…" : name;
      ctx.fillText(title, 72, 216);
      ctx.font = "30px " + mono;
      ctx.fillStyle = "#4C4636";
      ctx.fillText("$" + symbol + " · " + shortMint(v.mint), 74, 262);
      ctx.fillStyle = "#221D14";
      ctx.font = "italic 600 34px " + serif;
      var y = wrapText(ctx, v.milestone || "", 72, 330, 700, 42);
      ctx.font = "400 31px " + serif;
      y = wrapText(ctx, causeOfDeath(v), 72, y + 8, 880, 40);
      var ageCtx = ageContext(v);
      if (ageCtx) {
        ctx.font = "italic 400 27px " + serif;
        ctx.fillStyle = "#4C4636";
        y = wrapText(ctx, ageCtx.line, 72, y + 6, 880, 36);
      }
      if (v._exitLine && y <= 502) {
        ctx.font = "600 26px " + serif;
        ctx.fillStyle = "#221D14";
        y = wrapText(ctx, v._exitLine, 72, y + 4, 880, 34);
      }
      ctx.fillStyle = "#221D14";
      ctx.font = "26px " + mono;
      ctx.fillText("≤ ~0.07% of launchpad launches alive at day 30",
                   72, 528);
      ctx.font = "23px " + type;
      ctx.fillStyle = "#4C4636";
      ctx.fillText("Data by CoinGecko API · " +
                   "github.com/denyafr14/still-alive", 72, 566);
      // Rubber stamp, top right, landed at an angle.
      ctx.save();
      ctx.translate(950, 250);
      ctx.rotate(-5 * Math.PI / 180);
      ctx.globalAlpha = 0.88;
      ctx.strokeStyle = stampColor;
      ctx.fillStyle = stampColor;
      ctx.lineWidth = 5;
      var stampText = v.status_label;
      ctx.font = "700 54px " + type;
      var tw = ctx.measureText(stampText).width;
      var bw = tw + 56, bh = 104;
      ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
      ctx.lineWidth = 2;
      ctx.strokeRect(-bw / 2 + 9, -bh / 2 + 9, bw - 18, bh - 18);
      ctx.textAlign = "center";
      ctx.fillText(stampText, 0, 20);
      ctx.restore();
      return canvas;
    }
    var ready = (document.fonts && document.fonts.ready)
      ? document.fonts.ready : Promise.resolve();
    ready.then(function () {
      var canvas = draw();
      var filename = "still-alive-" +
        String(symbol).toLowerCase().replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") + ".png";
      canvas.toBlob(function (blob) {
        if (!blob) return;
        var file = null;
        try {
          file = new File([blob], filename, { type: "image/png" });
        } catch (e) { file = null; }
        if (file && navigator.canShare &&
            navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file],
                            title: "Still Alive? — " + name })
            .catch(function () { /* user dismissed the share sheet */ });
          return;
        }
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        if (btn) {
          btn.textContent = "Saved";
          setTimeout(function () {
            btn.textContent = "Download certificate";
          }, 1600);
        }
      }, "image/png");
    });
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
    html += tokenAvatarHtml(token, false);
    html += "<div>" +
      '<div class="token-name">' +
        esc(token.name || (v.status === "not-indexed"
          ? "Unknown token" : "Unnamed token")) + "</div>" +
      (token.symbol
        ? '<div class="token-symbol">' + esc(token.symbol) + "</div>" : "") +
      '<p class="milestone">' + esc(v.milestone) + "</p>" +
      (causeOfDeath(v)
        ? '<p class="cause-line">' + esc(causeOfDeath(v)) + "</p>" : "") +
      (ageContext(v)
        ? '<p class="age-line">' + esc(ageContext(v).line) +
          ' <span class="age-basis">' + esc(ageContext(v).basis) +
          "</span></p>" : "") +
      (v.status !== "not-indexed"
        ? '<p class="exit-line">Exit test: asking Jupiter…</p>' : "") +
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
      encodeURIComponent(obituaryText(v, { share: true })) +
        '">Share on X</a>' +
      '<button type="button" class="cert-btn">Download certificate' +
      "</button></div>";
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
    var certBtn = cardBox.querySelector(".cert-btn");
    if (certBtn) {
      certBtn.addEventListener("click", function () {
        downloadCertificate(v, certBtn);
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
    if (v.status !== "not-indexed" && MINT_RE.test(v.mint || "")) {
      var exitNode = cardBox.querySelector(".exit-line");
      runExitTest(v).then(function (line) {
        v._exitLine = line;
        if (exitNode && document.contains(exitNode)) {
          exitNode.textContent = line;
          var card = exitNode.closest(".verdict-card");
          var shareBtn = card && card.querySelector(".share-x-btn");
          if (shareBtn) {
            shareBtn.href = "https://twitter.com/intent/tweet?text=" +
              encodeURIComponent(obituaryText(v, { share: true }));
          }
        }
      });
    }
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
    return tokenAvatarHtml(token, true) +
      '<span class="b-name">' +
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

  /* ---------- Same-name comparison --------------------------------
   * Type a name, get the same-name Solana tokens side by side: same
   * verdict rule as the single-mint checker, components shown, no
   * invented score, no exit test in the list. Clicking a card opens
   * the full verdict. Backend: /api/compare (same-origin first, then
   * the hosted worker, like fetchVerdict). */
  var compareForm = document.getElementById("compare-form");
  var compareInput = document.getElementById("compare-input");
  var compareButton = document.getElementById("compare-button");
  var compareBox = document.getElementById("compare-results");

  function fetchCompare(base, query) {
    return fetch(base + "/api/compare?q=" + encodeURIComponent(query))
      .then(function (resp) {
        return resp.json().catch(function () { return {}; })
          .then(function (body) {
            return { status: resp.status, body: body };
          });
      });
  }

  function compareCardHtml(r) {
    var rows = [];
    function row(label, value) {
      if (value != null && value !== "") rows.push([label, value]);
    }
    // CoinGecko often has no market cap for onchain tokens, only
    // FDV. Show whichever is real under its own name; never dress
    // FDV up as market cap, never invent a number.
    if (r.market_cap_usd != null) {
      row("Market cap", fmtUsd(r.market_cap_usd));
    } else if (r.fdv_usd != null) {
      row("FDV", fmtUsd(r.fdv_usd));
    } else {
      row("Market cap", "—");
    }
    row("Reserve", fmtUsd(r.total_reserve_in_usd));
    row("Volume 24h", fmtUsd(r.volume_h24_usd));
    if (r.age_days != null) {
      row("Age, oldest pool found", fmtAge(r.age_days) +
        (r.oldest_pool_created_at
          ? " (" + fmtDocDate(r.oldest_pool_created_at) + ")" : ""));
    }
    if (r.origin_dex_label) row("Origin", r.origin_dex_label);
    if (r.holders_count != null) {
      row("Holders", fmtInt(r.holders_count) +
        (r.top10_percentage != null
          ? " · top 10 hold " + fmtPct1(r.top10_percentage) : ""));
    }
    row("Socials listed", r.socials && r.socials.length
      ? r.socials.join(" · ") : "none");
    var html = '<button type="button" class="compare-card status-' +
      esc(r.status) + '" data-mint="' + esc(r.mint) + '">';
    html += '<span class="compare-rank">No. ' + esc(r.rank) + "</span>";
    html += '<span class="compare-status">' + esc(r.status_label) +
      "</span>";
    if (r.is_earliest) {
      html += '<span class="compare-earliest">earliest of this name</span>';
    }
    html += '<span class="compare-id">' +
      tokenAvatarHtml({ name: r.name, symbol: r.symbol,
                        image_url: r.image_url }, true) +
      '<span class="compare-name">' + esc(r.name || "Unnamed token") +
      "</span>" +
      (r.symbol ? '<span class="compare-sym">' + esc(r.symbol) +
        "</span>" : "") + "</span>";
    html += '<span class="compare-mint mono">' + esc(shortMint(r.mint)) +
      "</span>";
    rows.forEach(function (pair) {
      html += '<span class="ledger-row"><span class="ledger-label">' +
        esc(pair[0]) + '</span><span class="leader" aria-hidden="true">' +
        '</span><span class="ledger-value">' + esc(pair[1]) +
        "</span></span>";
    });
    html += '<span class="compare-open">open full verdict →</span>';
    html += "</button>";
    return html;
  }

  function renderCompare(doc) {
    var results = doc.results || [];
    if (!results.length) {
      compareBox.innerHTML = '<div class="compare-empty">' +
        "<p>No Solana token in the CoinGecko index has \u201C" +
        esc(doc.query) + "\u201D in its name or symbol.</p>" +
        '<p class="compare-empty-note">Either it never launched, or ' +
        "it is already gone from the index. That is the finding.</p>" +
        "</div>";
      return;
    }
    var counts = doc.counts || {};
    var countParts = [];
    [["alive", "alive"], ["dying", "dying"], ["dead", "dead"],
     ["not-indexed", "not indexed"]].forEach(function (pair) {
      if (counts[pair[0]]) {
        countParts.push(counts[pair[0]] + " " + pair[1]);
      }
    });
    var html = '<div class="compare-head">' +
      '<h2 class="compare-title">\u201C' + esc(doc.query) + "\u201D — " +
      results.length + (results.length === 1 ? " token" : " tokens") +
      " share the name</h2>" +
      '<p class="compare-counts">' + esc(countParts.join(" · ")) +
      "</p>" +
      '<p class="compare-method">' + esc(doc.method || "") + "</p>" +
      "</div>";
    html += '<div class="compare-grid">';
    results.forEach(function (r) { html += compareCardHtml(r); });
    html += "</div>";
    html += '<p class="compare-foot">Data by CoinGecko API · checked ' +
      esc(fmtDocTime(doc.checked_at)) +
      " · tap a card for the full verdict</p>";
    compareBox.innerHTML = html;
    compareBox.querySelectorAll(".compare-card").forEach(function (card) {
      card.addEventListener("click", function () {
        var mint = card.getAttribute("data-mint");
        if (!MINT_RE.test(mint || "")) return;
        input.value = mint;
        try {
          history.replaceState(null, "",
            "?mint=" + encodeURIComponent(mint));
        } catch (e) { /* shareable URL is best-effort */ }
        liveCheck(mint);
      });
    });
  }

  function runCompare(query) {
    hideNotice();
    hideFormError();
    compareButton.disabled = true;
    compareButton.textContent = "Comparing…";
    compareBox.innerHTML = '<div class="loading-card">' +
      '<span class="loading-text">lining up the bodies…</span> ' +
      '<span class="mono">' + esc(query) + "</span></div>";
    function done(result) {
      compareButton.disabled = false;
      compareButton.textContent = "Compare";
      if (result.status === 200 && result.body &&
          Array.isArray(result.body.results)) {
        renderCompare(result.body);
        compareBox.scrollIntoView({ behavior: "smooth",
                                    block: "start" });
        return;
      }
      compareBox.innerHTML = "";
      showNotice((result.body && result.body.error) ||
        "Comparison failed (HTTP " + result.status + ").");
    }
    fetchCompare("", query)
      .then(function (result) {
        if (result.status === 404 || result.status === 503) {
          return fetchCompare(LIVE_BACKEND, query);
        }
        return result;
      }, function () {
        return fetchCompare(LIVE_BACKEND, query);
      })
      .then(done)
      .catch(function () {
        compareButton.disabled = false;
        compareButton.textContent = "Compare";
        compareBox.innerHTML = "";
        showNotice("Comparison unreachable. Try again in a minute.");
      });
  }

  if (compareForm) {
    compareForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var query = compareInput.value.trim().replace(/\s+/g, " ");
      if (query.length < 2 || !/[A-Za-z0-9]/.test(query)) {
        showFormError("Type a token name, at least 2 characters.");
        return;
      }
      runCompare(query);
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
  var initialQuery = (params.get("q") || "").trim();
  if (initialQuery.length >= 2 && compareInput) {
    compareInput.value = initialQuery;
    runCompare(initialQuery);
  }
})();
