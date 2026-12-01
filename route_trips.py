#!/usr/bin/env python3
"""Route every reachable trip from a station via a local OSRM server.

For a given origin station, looks up the stations reachable within 13 and 45
min (reachable/<id>.json) and asks OSRM for the bike route to each. Geometries
are stored as polyline-encoded strings (precision 5, OSRM's `geometries=polyline`).

Writes routes/<station_id>.json:

    {
      "station_id": "...",
      "origin": [lon, lat],
      "profile": "bike",
      "precision": 5,
      "13": {"<dest_id>": "<polyline>", ...},   # trips reachable <= 13 min
      "45": {"<dest_id>": "<polyline>", ...}     # trips reachable <= 45 min (superset)
    }

The 45 set is a superset of 13; each destination is routed only once and the
polyline string is referenced in both tiers.

OSRM's full-overview geometry carries a vertex every ~40m (~470k across a busy
dock's 45-min set). Each route is simplified (Douglas-Peucker, SIMPLIFY_M) before
it is stored: the drawn line is indistinguishable on the map, the file is ~4x
smaller, and the web app has less to decode and draw. The app simplifies again
on load (app/src/lib/tripLines.ts), so files routed before this are fine too.

Usage:  python3 route_trips.py [station_id]
"""
import json
import math
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

from pipeline_stations import load_stations

OSRM = "http://localhost:5000"
PROFILE = "bike"   # path segment is cosmetic; OSRM uses its compiled profile
REACHDIR = "reachable"
OUTDIR = "routes"
WORKERS = 16
RETRIES = 3
SIMPLIFY_M = 2.0   # Douglas-Peucker tolerance, metres (match tripLines.ts)

DEFAULT_STATION = "1965202298784063998"


# --- polyline (precision 5) + simplification ---------------------------------

def decode_polyline(s, precision=5):
    """Google encoded polyline -> [(lat, lon), ...]."""
    factor = 10 ** precision
    coords, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        deltas = []
        for _ in range(2):
            shift = result = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            deltas.append(~(result >> 1) if result & 1 else result >> 1)
        lat += deltas[0]
        lon += deltas[1]
        coords.append((lat / factor, lon / factor))
    return coords


def encode_polyline(coords, precision=5):
    """[(lat, lon), ...] -> Google encoded polyline."""
    factor = 10 ** precision
    out, plat, plon = [], 0, 0
    for lat, lon in coords:
        ilat, ilon = round(lat * factor), round(lon * factor)
        for d in (ilat - plat, ilon - plon):
            v = ~(d << 1) if d < 0 else d << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plon = ilat, ilon
    return "".join(out)


def simplify_polyline(poly, tol_m=SIMPLIFY_M):
    """Douglas-Peucker over an encoded polyline, in a local equirectangular
    plane (exact enough at city scale). Endpoints are always kept."""
    pts = decode_polyline(poly)
    n = len(pts)
    if n < 3:
        return poly
    ky = 111320.0
    kx = ky * math.cos(math.radians(pts[0][0]))
    xs = [lon * kx for _, lon in pts]
    ys = [lat * ky for lat, _ in pts]
    keep = [False] * n
    keep[0] = keep[-1] = True
    tol2 = tol_m * tol_m
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        dx, dy = xs[b] - xs[a], ys[b] - ys[a]
        len2 = dx * dx + dy * dy or 1.0
        worst, at = 0.0, -1
        for i in range(a + 1, b):
            u = ((xs[i] - xs[a]) * dx + (ys[i] - ys[a]) * dy) / len2
            u = 0.0 if u < 0 else 1.0 if u > 1 else u
            ex, ey = xs[a] + u * dx - xs[i], ys[a] + u * dy - ys[i]
            d2 = ex * ex + ey * ey
            if d2 > worst:
                worst, at = d2, i
        if worst > tol2:
            keep[at] = True
            stack.append((a, at))
            stack.append((at, b))
    return encode_polyline([p for p, k in zip(pts, keep) if k])


def load_coords():
    return {s["station_id"]: (s["lon"], s["lat"]) for s in load_stations()}


def route(coords, origin_id, dest_id):
    olon, olat = coords[origin_id]
    dlon, dlat = coords[dest_id]
    url = (f"{OSRM}/route/v1/{PROFILE}/{olon},{olat};{dlon},{dlat}"
           f"?overview=full&geometries=polyline")
    last = None
    for attempt in range(RETRIES):
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                data = json.loads(r.read())
            if data.get("code") != "Ok" or not data.get("routes"):
                return dest_id, None, f"no route ({data.get('code')})"
            geometry = simplify_polyline(data["routes"][0]["geometry"])
            return dest_id, geometry, None
        except Exception as e:  # noqa
            last = e
            time.sleep(0.5 * (attempt + 1))
    return dest_id, None, f"FAIL: {last}"


def route_station(sid, coords, ex):
    """Route every reachable trip from one station and write routes/<sid>.json.

    Reuses the shared ThreadPoolExecutor `ex`. Returns a (total, ok, fail)
    tuple, or None if the station has no reachable file.
    """
    reach_path = os.path.join(REACHDIR, f"{sid}.json")
    if not os.path.exists(reach_path):
        return None
    with open(reach_path) as f:
        reach = json.load(f)
    dests = [d for d in reach["45"] if d in coords]  # 45 is the full set
    missing_coords = len(reach["45"]) - len(dests)

    geom = {}
    failures = []
    futs = [ex.submit(route, coords, sid, d) for d in dests]
    for fut in as_completed(futs):
        dest_id, poly, err = fut.result()
        if poly is not None:
            geom[dest_id] = poly
        else:
            failures.append((dest_id, err))

    out = {
        "station_id": sid,
        "origin": list(coords[sid]),
        "profile": PROFILE,
        "precision": 5,
        "13": {d: geom[d] for d in reach["13"] if d in geom},
        "45": {d: geom[d] for d in reach["45"] if d in geom},
    }
    path = os.path.join(OUTDIR, f"{sid}.json")
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(out, f)
    os.replace(tmp, path)
    return len(dests), len(geom), len(failures), missing_coords


def run_one(sid, coords):
    if sid not in coords:
        sys.exit(f"Unknown station_id {sid}")
    os.makedirs(OUTDIR, exist_ok=True)
    t0 = time.time()
    print(f"Routing trips from {sid} ...", flush=True)
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        res = route_station(sid, coords, ex)
    if res is None:
        sys.exit(f"No reachable file for {sid}")
    ok, fail = res[1], res[2]
    print(f"wrote {OUTDIR}/{sid}.json in {time.time()-t0:.0f}s  "
          f"ok={ok} fail={fail}", flush=True)


def run_all(coords):
    os.makedirs(OUTDIR, exist_ok=True)
    sids = sorted(fn[:-5] for fn in os.listdir(REACHDIR) if fn.endswith(".json"))
    done = {fn[:-5] for fn in os.listdir(OUTDIR) if fn.endswith(".json")}
    todo = [s for s in sids if s not in done]
    print(f"{len(sids)} stations, {len(done)} already routed, "
          f"{len(todo)} to go", flush=True)

    t0 = time.time()
    routes_total = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        for i, sid in enumerate(todo, 1):
            if sid not in coords:
                print(f"  [{i}/{len(todo)}] {sid}: no coords, skipping", flush=True)
                continue
            res = route_station(sid, coords, ex)
            if res is None:
                continue
            ok, fail = res[1], res[2]
            routes_total += ok
            elapsed = time.time() - t0
            rate = routes_total / elapsed if elapsed else 0
            print(f"  [{i}/{len(todo)}] {sid}: ok={ok} fail={fail}  "
                  f"({rate:.0f} routes/s, {elapsed/60:.1f}m elapsed)", flush=True)
    print(f"\ndone: {len(todo)} stations, {routes_total} routes "
          f"in {(time.time()-t0)/60:.1f}m", flush=True)


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_STATION
    coords = load_coords()
    if arg == "all":
        run_all(coords)
    else:
        run_one(arg, coords)


if __name__ == "__main__":
    main()
