"""Collect a weekly launch cohort snapshot from the CoinGecko onchain API.

Usage:
    python3 collector.py --cohort 2026-10-05 --dex pump-fun
    python3 collector.py --cohort 2026-10-05 --dex all
    python3 collector.py --cohort 2026-10-05 --dex pump-fun --dry-run

The API key is read ONLY from the COINGECKO_API_KEY environment variable
(copy .env.example to .env and put your key there, or export it). The key
is never printed, never logged, and never written to any file.

What it does
------------
For one weekly cohort (Monday start, 7 days) and one launchpad dex, it
pages the megafilter endpoint sorted by pool creation time (newest first)
and keeps every pool whose pool_created_at falls inside the cohort week.

Sampling (see ../PILOT.md for the measured launch rates):
  * pump-fun (~313k pools/week): TIME-SLICE systematic sample. The cohort
    week is divided into 168 one-hour slices; 7 slices are sampled, one
    per day at staggered UTC hours (03, 09, 15, 21, 06, 12, 18), keeping
    every 10th pool inside each slice — expected yield ~1,300 pools per
    weekly cohort. (Whole-week stride sampling was tried first and is
    broken: stride 208 needs ~15,600 pages to reach 1,500 pools, but the
    per-dex cap is 900, so it stopped with ~86 pools.)
  * meteora-dbc / raydium-launchlab: full enumeration (k = 1).
  * boop-fun: no cohort — 0 launches in the last 7 days at pilot time;
    the collector refuses to fabricate one and exits with a note.

Output: data/snapshots/<today>/<dex>-<cohort>.json
Each pool record: pool id, pool address, base mint, created_at, dex,
reserve/volume at snapshot time, stage (bonding vs graduated).

--dry-run writes 5 fake-but-clearly-marked pools and makes NO network call.
"""

import argparse
import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config


def utcnow():
    return datetime.now(timezone.utc)


def parse_date(s):
    try:
        return datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        raise SystemExit(f"bad --cohort date {s!r}, expected YYYY-MM-DD")


def api_get(path, api_key, calls):
    """One GET with 429/5xx backoff. Returns parsed JSON. Never logs the key."""
    url = f"{config.BASE_URL}{path}"
    headers = {"x-cg-pro-api-key": api_key, "Accept": "application/json"}
    for attempt in range(config.MAX_RETRIES):
        calls[0] += 1
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=config.REQUEST_TIMEOUT_SECONDS) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            body = e.read().decode()[:200]
            if e.code == 429 or 500 <= e.code < 600:
                wait = config.RETRY_BASE_SECONDS * (2 ** attempt)
                retry_after = e.headers.get("Retry-After")
                if retry_after:
                    try:
                        wait = max(wait, float(retry_after))
                    except ValueError:
                        pass
                print(f"  HTTP {e.code} (attempt {attempt + 1}/{config.MAX_RETRIES}), "
                      f"waiting {wait:.0f}s ...", flush=True)
                time.sleep(wait)
                continue
            raise SystemExit(f"HTTP {e.code} from CoinGecko: {body}")
        except urllib.error.URLError as e:
            if attempt == config.MAX_RETRIES - 1:
                raise SystemExit(f"network error: {e}")
            print(f"  transport error {type(e).__name__} (attempt "
                  f"{attempt + 1}/{config.MAX_RETRIES}), waiting "
                  f"{config.RETRY_BASE_SECONDS * (2 ** attempt):.0f}s ...",
                  flush=True)
            time.sleep(config.RETRY_BASE_SECONDS * (2 ** attempt))
        except http.client.HTTPException as e:
            # IncompleteRead / RemoteDisconnected mid-body: the response
            # started but the connection dropped. Same retry as URLError;
            # without this the whole run dies (hit 3x on 5-6 Dec 2026).
            if attempt == config.MAX_RETRIES - 1:
                raise SystemExit(f"transport error: {e}")
            print(f"  transport error {type(e).__name__} (attempt "
                  f"{attempt + 1}/{config.MAX_RETRIES}), waiting "
                  f"{config.RETRY_BASE_SECONDS * (2 ** attempt):.0f}s ...",
                  flush=True)
            time.sleep(config.RETRY_BASE_SECONDS * (2 ** attempt))
    raise SystemExit("gave up after retries")


def pool_record(pool):
    """Flatten one megafilter pool into the snapshot record format."""
    attrs = pool.get("attributes", {}) or {}
    rels = pool.get("relationships", {}) or {}
    dex = (rels.get("dex", {}) or {}).get("data", {}).get("id", "")
    base = (rels.get("base_token", {}) or {}).get("data", {}).get("id", "")
    base_mint = base.split("_", 1)[1] if "_" in base else base
    vol = attrs.get("volume_usd", {}) or {}
    try:
        reserve = float(attrs.get("reserve_in_usd") or 0)
    except (TypeError, ValueError):
        reserve = 0.0
    try:
        vol_h24 = float(vol.get("h24") or 0)
    except (TypeError, ValueError):
        vol_h24 = 0.0
    return {
        "pool_id": pool.get("id", ""),
        "address": attrs.get("address", ""),
        "base_mint": base_mint,
        "created_at": attrs.get("pool_created_at", ""),
        "dex": dex,
        "reserve_in_usd": reserve,
        "volume_h24_usd": vol_h24,
        "fdv_usd": attrs.get("fdv_usd"),
        "stage": "bonding" if dex in config.BONDING_DEXES else "graduated",
    }


def timeslice_windows(cohort_start):
    """The 7 one-hour slices for pump-fun sampling: one per cohort day at
    the staggered UTC hours in config.PUMP_SLICE_HOURS. Returns a list of
    (slice_start, slice_end) datetimes, UTC."""
    windows = []
    for day_offset, hour in enumerate(config.PUMP_SLICE_HOURS):
        start = cohort_start + timedelta(days=day_offset, hours=hour)
        windows.append((start, start + timedelta(hours=1)))
    return windows


def collect_slice(dex, slice_start, slice_end, api_key, calls, stride):
    """Page one 1-hour slice of the megafilter, newest first, keeping every
    stride-th pool created inside the slice. Returns (kept, stats).

    Age-window edge note: the megafilter takes integer-hour ages, so the
    requested window is widened by 1h on the low side (age_min - 1) AND
    by 1h on the high side (age_max + 1, a ceiling). The +1 is essential:
    the API's window returns pools ~1h newer than the requested ages, so
    without it the window's old edge sits after the slice start and the
    slice's own hour is never returned (first Dec run: slices returned
    only their last few minutes — 165, 69, 0 pools seen). With both
    widenings the window covers the whole slice under either float or
    floored age rounding; pools outside the slice are dropped by the
    client-side created_at check below, and paging stops as soon as
    created_at falls before slice_start.
    """
    now = utcnow()
    if slice_start >= now:
        # Future slice (e.g. the Dec 5/6 slices of a live cohort week):
        # never query it — the age window would come out min > max and
        # the API rejects it with HTTP 400. Skip and let the caller
        # record it; the daily cron re-collects the slice once it is past.
        stats = {"slice_start": slice_start.isoformat(),
                 "slice_end": slice_end.isoformat(),
                 "age_hour_min": None, "age_hour_max": None,
                 "pages": 0, "seen": 0, "kept": 0,
                 "stride": stride,
                 "skipped": "slice starts in the future"}
        return [], stats
    age_min = max(0, int((now - slice_end).total_seconds() // 3600) - 1)
    age_max = int((now - slice_start).total_seconds() // 3600) + 1
    kept, seen = [], 0
    position = 0  # position in creation order among in-slice pools
    page = 1
    done = False
    while not done and page <= config.MAX_PAGES_PER_SLICE:
        params = {
            "page": page,
            "networks": config.NETWORK,
            "dexes": dex,
            "sort": "pool_created_at_desc",
            "pool_created_hour_min": age_min,
            "pool_created_hour_max": age_max,
        }
        payload = api_get("/onchain/pools/megafilter?" + urllib.parse.urlencode(params),
                          api_key, calls)
        data = payload.get("data", []) or []
        if not data:
            break
        for pool in data:
            rec = pool_record(pool)
            created = rec["created_at"]
            if not created:
                continue
            created_dt = datetime.fromisoformat(created.replace("Z", "+00:00"))
            if created_dt < slice_start:
                done = True  # sorted newest-first: older pages only get older
                break
            if created_dt >= slice_end:
                continue  # pool created after the slice (age-window edge)
            seen += 1
            position += 1
            if (position - 1) % stride == 0:
                kept.append(rec)
        page += 1
    stats = {"slice_start": slice_start.isoformat(),
             "slice_end": slice_end.isoformat(),
             "age_hour_min": age_min, "age_hour_max": age_max,
             "pages": page - 1, "seen": seen, "kept": len(kept),
             "stride": stride}
    return kept, stats


def collect_dex(dex, cohort_start, cohort_end, api_key, calls):
    """Page the megafilter for one dex/cohort week. Returns (pools, stats)."""
    spec = config.DEXES[dex]
    mode = spec["mode"]
    if mode == "none":
        print(f"  {dex}: no cohort — 0 launches in the last 7 days at pilot "
              f"time (newest pool in index: 2 May 2025). Skipping.")
        return [], {"mode": mode, "pages": 0, "seen_in_window": 0, "kept": 0}

    now = utcnow()
    # Age window in hours: a pool created at T has age (now - T) hours.
    # Cohort week [start, end): min age = hours(now - end), max = hours(now - start).
    # +1 ceiling on age_max, same off-by-one as the pump slices: without
    # it the window's old edge sits ~1h after the cohort start and the
    # first ~hour of launches is never returned. Pools outside the cohort
    # are dropped by the client-side created_at check; paging stops as
    # soon as created_at falls before cohort_start.
    age_min = max(0, int((now - cohort_end).total_seconds() // 3600))
    age_max = int((now - cohort_start).total_seconds() // 3600) + 1
    if age_max <= 0:
        raise SystemExit(f"cohort {cohort_start.date()} starts in the future")

    if mode == "sample":
        # Time-slice systematic sampling (see config.PUMP_SLICE_HOURS):
        # 7 one-hour slices, one per day, stride 10 inside each slice.
        stride = config.PUMP_SLICE_STRIDE
        target = spec["target_sample"]
        print(f"  {dex}: mode={mode} (time-slice), stride={stride}, "
              f"nominal target~{target}, cap {config.MAX_PAGES_PER_SLICE} pages/slice")
        kept, seen_total, pages_total = [], 0, 0
        slice_stats = []
        for slice_start, slice_end in timeslice_windows(cohort_start):
            s_kept, s_stats = collect_slice(dex, slice_start, slice_end,
                                            api_key, calls, stride)
            kept.extend(s_kept)
            seen_total += s_stats["seen"]
            pages_total += s_stats["pages"]
            slice_stats.append(s_stats)
            if s_stats.get("skipped"):
                print(f"    slice {slice_start.strftime('%Y-%m-%d %H:%M')}–"
                      f"{slice_end.strftime('%H:%M')} UTC: skipped "
                      f"({s_stats['skipped']})", flush=True)
            else:
                print(f"    slice {slice_start.strftime('%Y-%m-%d %H:%M')}–"
                      f"{slice_end.strftime('%H:%M')} UTC: "
                      f"{s_stats['pages']} pages, seen {s_stats['seen']}, "
                      f"kept {len(s_kept)}", flush=True)
            # Incremental snapshot: write/merge after every slice so a
            # crash keeps the slices already collected. (First Dec run
            # lost the 24 pools kept in slices 1-3 when the collector
            # died mid-slice, because the file was written only at the
            # end.) The file is marked partial until the final write in
            # main() overwrites it with the complete snapshot.
            partial_stats = {"mode": mode, "sampling_method": "timeslice",
                             "slice_hours_utc": config.PUMP_SLICE_HOURS,
                             "stride": stride, "target_sample": target,
                             "pages": pages_total,
                             "seen_in_window": seen_total,
                             "kept": len(kept), "slices": slice_stats,
                             "partial": True,
                             "age_hour_min": age_min, "age_hour_max": age_max}
            write_snapshot(dex, cohort_start.strftime("%Y-%m-%d"), kept,
                           partial_stats)
        stats = {"mode": mode, "sampling_method": "timeslice",
                 "slice_hours_utc": config.PUMP_SLICE_HOURS,
                 "stride": stride, "target_sample": target,
                 "pages": pages_total, "seen_in_window": seen_total,
                 "kept": len(kept), "slices": slice_stats,
                 "partial": False,
                 "age_hour_min": age_min, "age_hour_max": age_max}
        return kept, stats

    # Full enumeration (meteora-dbc, raydium-launchlab): stride 1.
    stride, target = 1, None
    print(f"  {dex}: mode={mode}, age window {age_min}-{age_max}h, "
          f"stride={stride}")

    kept, seen = [], 0
    position = 0  # position in creation order within the window
    page = 1
    done = False
    while not done and page <= config.MAX_PAGES_PER_DEX:
        params = {
            "page": page,
            "networks": config.NETWORK,
            "dexes": dex,
            "sort": "pool_created_at_desc",
            "pool_created_hour_min": age_min,
            "pool_created_hour_max": age_max,
        }
        payload = api_get("/onchain/pools/megafilter?" + urllib.parse.urlencode(params),
                          api_key, calls)
        data = payload.get("data", []) or []
        if not data:
            break
        for pool in data:
            rec = pool_record(pool)
            created = rec["created_at"]
            if not created:
                continue
            created_dt = datetime.fromisoformat(created.replace("Z", "+00:00"))
            if created_dt < cohort_start:
                done = True  # sorted newest-first: older pages only get older
                break
            if created_dt >= cohort_end:
                continue  # pool created after the cohort week (age window edge)
            seen += 1
            position += 1
            if (position - 1) % stride == 0:
                kept.append(rec)
        page += 1
        if page % 50 == 0:
            print(f"    ... page {page}, seen {seen}, kept {len(kept)}", flush=True)
        if (page - 1) % 100 == 0 and page > 1:
            # Checkpoint (same crash-resilience idea as the pump slices):
            # a crash mid-enumeration keeps the pages done so far, marked
            # partial. The final write in main() overwrites with the
            # complete snapshot.
            write_snapshot(dex, cohort_start.strftime("%Y-%m-%d"), kept,
                           {"mode": mode, "pages": page - 1,
                            "seen_in_window": seen, "kept": len(kept),
                            "stride": stride, "target_sample": target,
                            "age_hour_min": age_min, "age_hour_max": age_max,
                            "partial": True})
            print(f"    ... checkpoint written at page {page - 1}", flush=True)

    stats = {"mode": mode, "pages": page - 1, "seen_in_window": seen,
             "kept": len(kept), "stride": stride,
             "target_sample": target, "age_hour_min": age_min,
             "age_hour_max": age_max, "partial": False}
    return kept, stats


def write_snapshot(dex, cohort_str, pools, stats):
    today = utcnow().strftime("%Y-%m-%d")
    outdir = os.path.join(config.SNAPSHOT_DIR, today)
    os.makedirs(outdir, exist_ok=True)
    path = os.path.join(outdir, f"{dex}-{cohort_str}.json")
    doc = {
        "cohort": cohort_str,
        "dex": dex,
        "snapshot_at": utcnow().isoformat(),
        "snapshot_date": today,
        "sampling": stats,
        "pools": pools,
    }
    with open(path, "w") as f:
        json.dump(doc, f, indent=2)
    return path


def dry_run_snapshot(dex, cohort_str):
    """5 fake pools, clearly marked, no network call."""
    base = datetime(2026, 10, 5, 12, 0, tzinfo=timezone.utc)
    pools = []
    for i in range(5):
        pools.append({
            "pool_id": f"DRYRUN-{dex}-{i + 1}",
            "address": f"DryRunAddress{i + 1:03d}xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            "base_mint": f"DryRunMint{i + 1:03d}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
            "created_at": (base + timedelta(hours=i * 5)).isoformat().replace("+00:00", "Z"),
            "dex": dex,
            "reserve_in_usd": 1500.0 + i * 100,
            "volume_h24_usd": 25.0 * (i + 1),
            "fdv_usd": 5000.0,
            "stage": "bonding" if dex in config.BONDING_DEXES else "graduated",
            "fake": True,
        })
    stats = {"mode": "dry-run", "pages": 0, "seen_in_window": 5, "kept": 5,
             "stride": 1, "target_sample": None,
             "note": "DRY-RUN sample: fake pools, no network call, not real data"}
    path = write_snapshot(dex, cohort_str, pools, stats)
    print(f"  dry-run snapshot: {path} (5 fake pools)")
    return path


def main():
    ap = argparse.ArgumentParser(description="Collect a weekly launch cohort snapshot")
    ap.add_argument("--cohort", required=True, help="cohort week start, YYYY-MM-DD (Monday)")
    ap.add_argument("--dex", default=None,
                    help="launchpad dex id (pump-fun, meteora-dbc, "
                         "raydium-launchlab, boop-fun) or 'all' "
                         "(not needed with --print-slices)")
    ap.add_argument("--dry-run", action="store_true",
                    help="write 5 fake pools, make no network call")
    ap.add_argument("--print-slices", action="store_true",
                    help="print the 7 time-slice hour ranges for the cohort "
                         "and exit (no network call; unit-style check of the "
                         "sampling design)")
    args = ap.parse_args()

    cohort_start = parse_date(args.cohort)
    if args.print_slices:
        print(f"cohort {args.cohort} time slices (UTC):")
        for day_offset, (s, e) in enumerate(timeslice_windows(cohort_start)):
            print(f"  day{day_offset} {s.strftime('%Y-%m-%d %H:%M')}–"
                  f"{e.strftime('%H:%M')} (hour {config.PUMP_SLICE_HOURS[day_offset]:02d}:00)")
        return

    if not args.dex:
        raise SystemExit("--dex is required (choose a dex id or 'all')")
    if args.dex != "all" and args.dex not in config.DEXES:
        raise SystemExit(f"unknown dex {args.dex!r}; choose from "
                         f"{sorted(config.DEXES)} or 'all'")
    dexes = sorted(config.DEXES) if args.dex == "all" else [args.dex]
    cohort_end = cohort_start + timedelta(days=config.COHORT_DAYS)

    api_key = None
    if not args.dry_run:
        api_key = os.environ.get("COINGECKO_API_KEY")
        if not api_key:
            raise SystemExit(
                "COINGECKO_API_KEY is not set.\n"
                "Copy .env.example to .env and put your key there, then run:\n"
                "  set -a; source .env; set +a; python3 collector.py --cohort "
                f"{args.cohort} --dex {args.dex}\n"
                "Or run with --dry-run to test without a key.")

    print(f"cohort {args.cohort} ({cohort_start.date()} .. {cohort_end.date()}), "
          f"dexes: {', '.join(dexes)}")
    calls = [0]
    for dex in dexes:
        if args.dry_run:
            dry_run_snapshot(dex, args.cohort)
        else:
            pools, stats = collect_dex(dex, cohort_start, cohort_end, api_key, calls)
            if pools or stats["mode"] == "none":
                path = write_snapshot(dex, args.cohort, pools, stats)
                print(f"  snapshot: {path} ({len(pools)} pools, "
                      f"{stats['pages']} pages, {stats['seen_in_window']} seen)")
            else:
                print(f"  {dex}: no pools in window, nothing written")
    print(f"done. CoinGecko calls used: {calls[0]}")


if __name__ == "__main__":
    main()
