// Animated routed-trip lines, drawn with deck.gl over the MapLibre map.
//
// On selection we decode the origin station's per-destination polylines and
// split them into two tiers (≤13 min and the <45 min ). Each vertex
// carries a timestamp = the ride time to reach it at a constant 11.2 mph. The
// two tiers are driven INDEPENDENTLY via setTiers(): the "near" step draws the
// ≤13 set out, the "far" step draws the full ≤45 set out in all-blue.
//
// Each line carries a head (ScatterplotLayer): a bead rides the drawing front,
// then "plops" (scale overshoot) into the destination dock. Lines are drawn as
// fixed-length comets (TRAIL_SECONDS) that fade out behind the head, so a line
// fades away as it arrives. Rendered beneath the MapLibre station layer.

import { MapboxOverlay } from "@deck.gl/mapbox";
import { TripsLayer } from "deck.gl";
import { ScatterplotLayer } from "@deck.gl/layers";
import polyline from "@mapbox/polyline";
import type { Map } from "maplibre-gl";
import type { Routes } from "./trips";
import { PLAYBACK_SPEEDUP, useHover, type StepKey } from "./store";
import { DOCKS_LAYER } from "./dockController";

export const COLOR_NEAR: [number, number, number] = [245, 83, 43]; // ≤13 min — brand orange
export const COLOR_ALL: [number, number, number] = [99, 102, 241]; // 13–45 min — indigo

// Ride speed used to convert route distance into ride time.
const SPEED_MPS = (11.2 * 1609.344) / 3600; // 11.2 mph ≈ 5.01 m/s
// Departure stagger: trips leave in order of straight-line distance from the
// origin (nearest first), spread across this fraction of the tier's slowest
// route duration. Produces a radial ripple; arrivals are not synced.
const SPREAD_FRAC = 0.5;

const TRIP_NEAR = "trip-near";
const TRIP_ALL = "trip-all";
const HEAD_LAYER = "trip-heads";

const TRAVEL_R = 3; // px — bead riding the head of a drawing line
const DOCK_R = 3; // px — dot once docked, while the step is still drawing
const PLOP_MS = 450; // wall-clock duration of the dock plop
// Once every trip in a step has docked (doneTimeOf), the docked dots ease down
// to this fraction of DOCK_R and of their opacity over SETTLE_MS, so a finished
// frame is a quiet field rather than a wall of full-strength dots. Fits inside
// the run (endTimeOf trails doneTimeOf by ~0.8s wall), so a resting frame at
// progress 1 is fully settled.
const SETTLED_SCALE = 0.7;
const SETTLED_ALPHA = 0.65;
const SETTLE_MS = 600;
const WHITE: [number, number, number] = [255, 255, 255];

// Auto-fit breathing room, in px. The frame is fitted to the docked POINTS, but
// each step's walkshed reaches a 5-minute walk past them, so the sides need
// room for that halo; the bottom also clears the control bar (Narrator: fixed
// at bottom-0, p-4 pb-10, ~44px of buttons → ~100px tall). The narrow mobile
// viewport can't spare as much, so it gets a tighter frame than desktop.
const MOBILE_BREAKPOINT = 768;
const FIT_PADDING_MOBILE = 40;
const FIT_PADDING_DESKTOP = 80;
const CONTROL_BAR_PX = 110; // extra at the bottom, under the step controls
type Padding = { top: number; bottom: number; left: number; right: number };
const fitPadding = (): Padding => {
  const p =
    window.innerWidth < MOBILE_BREAKPOINT ? FIT_PADDING_MOBILE : FIT_PADDING_DESKTOP;
  return { top: p, bottom: p + CONTROL_BAR_PX, left: p, right: p };
};

// Route simplification tolerance, metres. The routed polylines carry a vertex
// every ~40m (≈470k across a busy dock's ≤45 set); at this tolerance the drawn
// line is indistinguishable at any zoom the story uses, with ~85% fewer
// vertices. See simplify().
const SIMPLIFY_M = 2;

// TripsLayer draws every segment of every route each frame and only discards
// pixels outside the comet window in the fragment shader — so the full route
// network is rasterized per frame, hundreds of routes deep near the origin. On a
// phone GPU (and at DPR 3) that fill is what makes the draw-out stutter. This
// collapses a segment in the VERTEX shader when it lies entirely outside
// [currentTime - trailLength, currentTime], so only the live comets reach the
// rasterizer. Same uniforms, same data: nothing extra per frame on the CPU.
class CulledTripsLayer<D> extends TripsLayer<D> {
  static layerName = "CulledTripsLayer";
  getShaders() {
    const shaders = super.getShaders();
    shaders.inject = {
      ...shaders.inject,
      "vs:#main-end": `${shaders.inject["vs:#main-end"]}
if (instanceTimestamps > trips.currentTime ||
    (trips.fadeTrail && instanceNextTimestamps < trips.currentTime - trips.trailLength)) {
  gl_Position = vec4(0.0); // degenerate: the whole segment draws nothing
}
`,
    };
    return shaders;
  }
}

// Comet tail length, in ride-seconds. Speed is constant (SPEED_MPS), so this is
// a fixed on-the-ground length: each line is a moving segment of this span that
// fades out behind the head, so a line fully fades once its head docks.
const TRAIL_SECONDS = 180;

interface Trip {
  id: string; // destination station id
  path: [number, number][];
  timestamps: number[];
  color: [number, number, number];
}

interface Head {
  position: [number, number];
  radius: number;
  fill: [number, number, number, number]; // rgba
  line: [number, number, number, number]; // rgba
}

// Per-tier render state set by the phase sequence.
export interface TierState {
  visible: boolean;
  progress: number; // 0..1 draw-out
  opacity: number; // 0..1
  color?: [number, number, number]; // override the trips' baked color (else per-trip)
}

const HIDDEN: TierState = { visible: false, progress: 0, opacity: 1 };

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

// The trip-line frame is a pure function of (step, local progress t ∈ [0,1]):
// step "near" draws the ≤13 set out; step "far" draws the full ≤45 set out in
// all-blue. Returns the two tier states to feed setTiers — all camera/dock
// concerns live elsewhere.
export function tiersForPhase(
  phase: StepKey,
  t: number,
): { near: TierState; all: TierState } {
  if (phase === "near") {
    return {
      near: { visible: true, progress: clamp01(t), opacity: 1 },
      all: HIDDEN,
    };
  }
  // "far": the ≤45 set is a superset of the ≤13 set, so the all tier already
  // covers every near destination — draw it alone, recoloured all-blue. (Don't
  // also draw the near tier: it's scaled by nearEnd, not allEnd, so it'd crawl
  // out at ~nearEnd/allEnd speed as a redundant slow second wave.)
  return {
    near: HIDDEN,
    all: {
      visible: true,
      progress: clamp01(t),
      opacity: 1,
      color: COLOR_ALL,
    },
  };
}

// Interpolated [lng, lat] along a trip at ride-time `t`.
function positionAt(trip: Trip, t: number): [number, number] {
  const ts = trip.timestamps;
  const last = ts.length - 1;
  if (t <= 0) return trip.path[0];
  if (t >= ts[last]) return trip.path[last];
  let lo = 0,
    hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid + 1] <= t) lo = mid + 1;
    else hi = mid;
  }
  const seg = ts[lo + 1] - ts[lo] || 1;
  const f = (t - ts[lo]) / seg;
  const a = trip.path[lo],
    b = trip.path[lo + 1];
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
}

// Dock plop: scale overshoots then settles. p in [0, 1].
function overshoot(p: number): number {
  if (p <= 0) return 1;
  if (p >= 1) return 1;
  if (p < 0.4) return 1 + 0.4 * (p / 0.4); // 1 → 1.4
  if (p < 0.7) return 1.4 - 0.5 * ((p - 0.4) / 0.3); // 1.4 → 0.9
  return 0.9 + 0.1 * ((p - 0.7) / 0.3); // 0.9 → 1
}

// Rough equirectangular metres between two [lng, lat] points.
function meters(a: [number, number], b: [number, number]): number {
  const R = 6371000;
  const cosLat = Math.cos((a[1] * Math.PI) / 180);
  const dx = (((b[0] - a[0]) * Math.PI) / 180) * cosLat;
  const dy = ((b[1] - a[1]) * Math.PI) / 180;
  return R * Math.hypot(dx, dy);
}

function decode(
  id: string,
  poly: string,
  color: [number, number, number],
  start: number,
): Trip | null {
  // polyline.decode → [[lat, lng], ...]; deck wants [lng, lat].
  const path = polyline
    .decode(poly, 5)
    .map(([lat, lng]) => [lng, lat] as [number, number]);
  if (path.length < 2) return null;
  // timestamps are ride-seconds at SPEED_MPS (cumulative), offset by start.
  // Computed on the FULL path, before simplifying, so a kept vertex keeps its
  // true ride time and arrivals don't shift.
  const timestamps = [start];
  for (let i = 1; i < path.length; i++) {
    timestamps.push(
      timestamps[i - 1] + meters(path[i - 1], path[i]) / SPEED_MPS,
    );
  }
  return { id, color, ...simplify(path, timestamps, SIMPLIFY_M) };
}

// Douglas–Peucker over a path (and its parallel timestamps), keeping vertices
// that deviate more than `tol` metres from the simplified line. Works in a
// local equirectangular plane, which is exact enough at city scale.
function simplify(
  path: [number, number][],
  timestamps: number[],
  tol: number,
): { path: [number, number][]; timestamps: number[] } {
  const n = path.length;
  if (n < 3) return { path, timestamps };
  const ky = 111320; // metres per degree of latitude
  const kx = ky * Math.cos((path[0][1] * Math.PI) / 180);
  const xs = path.map((p) => p[0] * kx);
  const ys = path.map((p) => p[1] * ky);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const tol2 = tol * tol;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = xs[b] - xs[a];
    const dy = ys[b] - ys[a];
    const len2 = dx * dx + dy * dy || 1;
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const u = clamp01(((xs[i] - xs[a]) * dx + (ys[i] - ys[a]) * dy) / len2);
      const ex = xs[a] + u * dx - xs[i];
      const ey = ys[a] + u * dy - ys[i];
      const d2 = ex * ex + ey * ey;
      if (d2 > worst) {
        worst = d2;
        at = i;
      }
    }
    if (worst > tol2) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const outPath: [number, number][] = [];
  const outTimes: number[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) {
      outPath.push(path[i]);
      outTimes.push(timestamps[i]);
    }
  }
  return { path: outPath, timestamps: outTimes };
}

const lastArrival = (trips: Trip[]): number =>
  trips.reduce((m, t) => Math.max(m, t.timestamps[t.timestamps.length - 1]), 1);

// Dock plop length in ride-seconds (PLOP_MS is wall-clock).
const PLOP_RIDE_S = (PLOP_MS / 1000) * PLAYBACK_SPEEDUP;

// Ride-seconds by which the last trip has docked and finished its plop — the
// moment a step reads as "done" (see doneSecondsFor).
function doneTimeOf(trips: Trip[]): number {
  return lastArrival(trips) + PLOP_RIDE_S;
}

// Ride-seconds at progress 1. Runs on past doneTimeOf until the last comet's
// trail has fully faded, so a resting frame (t = 1) never freezes a tail.
function endTimeOf(trips: Trip[]): number {
  return lastArrival(trips) + Math.max(PLOP_RIDE_S, TRAIL_SECONDS);
}

// Push each trip's departure later in proportion to its straight-line distance
// from the origin, so trips ripple outward nearest-first. The offset is added to
// every timestamp (start = timestamps[0]); the farthest leaves at
// SPREAD_FRAC * the tier's slowest route duration. Mutates `trips` in place.
function staggerByDistance(trips: Trip[], origin: [number, number]) {
  const dist = (t: Trip) => meters(origin, t.path[t.path.length - 1]);
  const maxDist = trips.reduce((m, t) => Math.max(m, dist(t)), 0) || 1;
  const maxDur = trips.reduce(
    (m, t) => Math.max(m, t.timestamps[t.timestamps.length - 1]),
    0,
  );
  const spread = maxDur * SPREAD_FRAC;
  for (const t of trips) {
    const start = (dist(t) / maxDist) * spread;
    if (start)
      for (let i = 0; i < t.timestamps.length; i++) t.timestamps[i] += start;
  }
}

export class TripLines {
  private overlay: MapboxOverlay;
  private nearTrips: Trip[] = [];
  private allTrips: Trip[] = [];
  private nearEnd = 1;
  private allEnd = 1;
  private nearDone = 1;
  private allDone = 1;
  private origin: [number, number] | null = null; // [lng, lat]
  private map: Map;
  // Accumulated geographic extent of the drawn trip points. Only ever unions in
  // new points (never shrinks within a draw), so the camera eases strictly
  // outward and can't wobble back in. Reset on show()/clear().
  private pointBounds: [[number, number], [number, number]] | null = null;
  // When false, setTiers paints frames without touching the camera. Only a
  // running draw-out tween (via beginAutoFit) owns the camera — this keeps
  // static paints and the selection flyTo from being stomped by fitBounds.
  private autoFit = false;

  constructor(map: Map) {
    this.map = map;
    this.overlay = new MapboxOverlay({
      interleaved: true,
      layers: [],
      // Interleaved deck shares the map canvas and rewrites its cursor after
      // every pointer move — by default to "grab", which lands a frame after
      // Map.tsx has set "pointer" over a dock and makes the cursor flicker.
      // Derive it from the same hover state so the two writers always agree;
      // "" defers to MapLibre's own grab/grabbing CSS on the container.
      getCursor: () => (useHover.getState().hoveredId ? "pointer" : ""),
    });
    map.addControl(this.overlay);
  }

  // Only insert under the station layer once it exists (added on map `load`).
  private beforeId(): string | undefined {
    return this.map.getLayer(DOCKS_LAYER) ? DOCKS_LAYER : undefined;
  }

  getOrigin(): [number, number] | null {
    return this.origin;
  }

  // Total ride-seconds for a phase's draw-out (departure stagger + travel, then
  // until the last trail fades). Drives constant-bike-speed playback in
  // StoryController.
  rideSecondsFor(phase: StepKey): number {
    return phase === "near" ? this.nearEnd : this.allEnd;
  }

  // Ride-seconds into the draw-out at which every trip has docked (plop
  // included). Earlier than rideSecondsFor: the story moves on here while the
  // last trails finish fading.
  doneSecondsFor(phase: StepKey): number {
    return phase === "near" ? this.nearDone : this.allDone;
  }

  private tripsFor(phase: StepKey): Trip[] {
    return phase === "near" ? this.nearTrips : this.allTrips;
  }

  // Per-destination arrival as wall-ms from the start of this step's draw-out —
  // the instant that dock's bead docks. Trip timestamps are ride-seconds and the
  // draw-out plays at PLAYBACK_SPEEDUP, so this is the same conversion play()
  // uses for its duration. Feeds DockController.Selection.delays, which is in
  // wall-ms, so the dot plop lands on the arriving line's frame.
  arrivalDelays(phase: StepKey): globalThis.Map<string, number> {
    const out = new globalThis.Map<string, number>();
    for (const t of this.tripsFor(phase)) {
      const arrival = t.timestamps[t.timestamps.length - 1];
      out.set(t.id, (arrival * 1000) / PLAYBACK_SPEEDUP);
    }
    return out;
  }

  // Decode a station's routes into the two tiers. The all tier is the <45 min
  // band; the ≤13 set is its own tier (and stays its colour throughout).
  show(routes: Routes) {
    const near = new Set(Object.keys(routes["13"]));
    this.nearTrips = Object.keys(routes["13"])
      .map((dest) => decode(dest, routes["13"][dest], COLOR_NEAR, 0))
      .filter((t): t is Trip => t !== null);
    this.allTrips = Object.keys(routes["45"])
      .map((dest) => decode(dest, routes["45"][dest], COLOR_ALL, 0))
      .filter((t): t is Trip => t !== null);

    this.origin = routes.origin;
    // staggerByDistance(this.nearTrips, this.origin);
    // staggerByDistance(this.allTrips, this.origin);
    this.nearEnd = endTimeOf(this.nearTrips);
    this.allEnd = endTimeOf(this.allTrips);
    this.nearDone = doneTimeOf(this.nearTrips);
    this.allDone = doneTimeOf(this.allTrips);
    this.pointBounds = null;

    this.setTiers(HIDDEN, HIDDEN);
  }

  // Drive the two tiers. Called every frame by the phase sequence.
  setTiers(near: TierState, all: TierState) {
    const heads: Head[] = [];

    // Union each drawn point into the accumulated extent (monotonic — never
    // shrinks within a draw), so the camera below only ever eases outward.
    let grew = false;
    const includePoint = (p: [number, number]) => {
      if (!this.pointBounds) {
        this.pointBounds = [
          [p[0], p[1]],
          [p[0], p[1]],
        ];
        grew = true;
        return;
      }
      const b = this.pointBounds;
      if (p[0] < b[0][0]) {
        b[0][0] = p[0];
        grew = true;
      }
      if (p[1] < b[0][1]) {
        b[0][1] = p[1];
        grew = true;
      }
      if (p[0] > b[1][0]) {
        b[1][0] = p[0];
        grew = true;
      }
      if (p[1] > b[1][1]) {
        b[1][1] = p[1];
        grew = true;
      }
    };

    const build = (
      trips: Trip[],
      end: number,
      done: number,
      tier: TierState,
    ) => {
      if (!tier.visible) return;
      const time = tier.progress * end;
      const alpha = Math.round(tier.opacity * 255);
      // 0 while trips are still arriving → 1 once the whole step has settled.
      const settleMs = ((time - done) / PLAYBACK_SPEEDUP) * 1000;
      const settle = clamp01(settleMs / SETTLE_MS);
      const dockScale = 1 + (SETTLED_SCALE - 1) * settle;
      const dockAlpha = Math.round(alpha * (1 + (SETTLED_ALPHA - 1) * settle));
      for (const t of trips) {
        if (time < t.timestamps[0]) continue; // not departed (jitter window)
        const col = tier.color ?? t.color; // tier override, else baked per-trip
        const arrival = t.timestamps[t.timestamps.length - 1];
        let pos: [number, number];
        let radius: number;
        let fill: [number, number, number, number];
        let line: [number, number, number, number];
        if (time < arrival) {
          pos = positionAt(t, time); 
          includePoint(pos);

          radius = TRAVEL_R;
          fill = [...WHITE, alpha];
          line = [...col, alpha];
        } else {
          const plopMs = ((time - arrival) / PLAYBACK_SPEEDUP) * 1000;
          radius = DOCK_R * overshoot(Math.min(plopMs / PLOP_MS, 1)) * dockScale;
          pos = t.path[t.path.length - 1];
          includePoint(pos);

          fill = [...col, dockAlpha];
          line = [...WHITE, dockAlpha];
        }
        heads.push({ position: pos, radius, fill, line });
      }
    };

    // All first, near last: when both tiers show (the far step's toggle), the
    // ≤13 docks sit on top of the ≤45 superset instead of being buried under it.
    build(this.allTrips, this.allEnd, this.allDone, all);
    build(this.nearTrips, this.nearEnd, this.nearDone, near);

    // Frame the accumulated point extent — but only while a draw-out tween owns
    // the camera (beginAutoFit)
    if (this.autoFit && this.pointBounds && grew) {
      this.map.fitBounds(this.pointBounds, {
        padding: fitPadding(),
        duration: 100,
      });
    }

    const beforeId = this.beforeId();
    const tripLayer = (
      id: string,
      trips: Trip[],
      end: number,
      tier: TierState,
    ) =>
      new CulledTripsLayer<Trip>({
        id,
        data: tier.visible ? trips : [],
        getPath: (d) => d.path,
        getTimestamps: (d) => d.timestamps,
        getColor: (d) => tier.color ?? d.color,
        updateTriggers: { getColor: tier.color?.join() ?? "self" },
        getWidth: 4,
        widthUnits: "pixels",
        widthMinPixels: 2.5,
        capRounded: true,
        jointRounded: true,
        opacity: tier.opacity,
        currentTime: tier.progress * end,
        trailLength: TRAIL_SECONDS, // fixed-length comet that fades behind the head
        fadeTrail: true,
        // valid in interleaved mode; not in the layer prop typings
        // @ts-expect-error
        beforeId,
      });

    this.overlay.setProps({
      layers: [
        // near under all so the 45-min set overlays the faded 13-min set
        tripLayer(TRIP_NEAR, this.nearTrips, this.nearEnd, near),
        tripLayer(TRIP_ALL, this.allTrips, this.allEnd, all),
        new ScatterplotLayer<Head>({
          id: HEAD_LAYER,
          data: heads,
          getPosition: (d) => d.position,
          getRadius: (d) => d.radius,
          getFillColor: (d) => d.fill,
          getLineColor: (d) => d.line,
          radiusUnits: "pixels",
          stroked: true,
          lineWidthUnits: "pixels",
          getLineWidth: 1.2,
          // valid in interleaved mode; not in the layer prop typings
          // @ts-expect-error
          beforeId,
        }),
      ],
    });
  }

  // Take camera ownership for a draw-out tween: seed the extent from the CURRENT
  // viewport (so framing grows outward from wherever the camera is now — e.g.
  // after the selection flyTo) and enable the per-frame outward fit.
  //
  // Remove the padding from the viewport so that the first call to fitBounds doesn't jump the camera unexpectedly.
  beginAutoFit() {
    const el = this.map.getContainer();
    const w = el.clientWidth;
    const h = el.clientHeight;
    const p = fitPadding();
    // Guard a viewport too small to inset (narrow phones, split panes): no
    // side may eat past the middle.
    const clampX = (v: number) => Math.min(v, Math.max(0, w / 2 - 1));
    const clampY = (v: number) => Math.min(v, Math.max(0, h / 2 - 1));
    // unproject takes CSS pixels — clientWidth/Height, not the DPR-scaled canvas.
    const sw = this.map.unproject([clampX(p.left), h - clampY(p.bottom)]);
    const ne = this.map.unproject([w - clampX(p.right), clampY(p.top)]);
    this.pointBounds = [
      [sw.lng, sw.lat],
      [ne.lng, ne.lat],
    ];
    this.autoFit = true;
  }

  // Release camera ownership; subsequent static paints leave the camera alone.
  endAutoFit() {
    this.autoFit = false;
  }

  clear() {
    this.nearTrips = [];
    this.allTrips = [];
    this.pointBounds = null;
    this.autoFit = false;
    this.overlay.setProps({ layers: [] });
  }

  dispose() {
    this.overlay.setProps({ layers: [] });
  }
}
