import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl, {
  type MapLayerMouseEvent,
  type MapLibreEvent,
} from "maplibre-gl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import useMeasure from "react-use-measure";
import {
  DockController,
  stationPaint,
  stationHitPaint,
  DOCKS_SOURCE,
  DOCKS_PIN_SOURCE,
  DOCKS_LAYER,
  DOCKS_HIT_LAYER,
  DOCKS_ICON_LAYER,
  ZOOM_CIRCLE,
  ZOOM_BUBBLE_FULL,
  type StationPoint,
  stationIconPaint,
  stationIconLayout,
  loadDockIcon,
} from "../lib/dockController";
import StationBubbles from "./StationBubble";
import Landmarks from "./Landmarks";
import { TripLines } from "../lib/tripLines";
import { useApp, useHover } from "../lib/store";
import { useReach, useRoutes, useWalkshed } from "../lib/queries";
import { useResetMap, useSelectStation } from "../lib/mapControl";
import { useMapStore } from "../lib/mapStore";
import { StoryController } from "../lib/storyController";
import { WalkshedLayer } from "../lib/walksheds";
import { toStation } from "../lib/handlers";
import {
  BRAND_ORANGE,
  COVERAGE_LINE_COLOR,
  COVERAGE_LINE_DASH,
  COVERAGE_LINE_WIDTH,
  COVERAGE_URL,
  FULL_VIEW,
} from "../lib/constants";
import Narrator from "./Narrator";
import { ExploreHint } from "./Legend";
import { SearchBar } from "./SearchBar";
import { useIsMobile } from "../lib/useIsMobile";
import { pointerCanHover } from "../lib/pointer";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import IntroOverlay from "./IntroOverlay";
import type { FeatureCollection, Point } from "geojson";
import {
  AttributionControl,
  Layer,
  Map as MaplibreMap,
  Source,
  type MapRef,
} from "react-map-gl/maplibre";
import type { Suggestion } from "../lib/geocodeSearch";

const STADIA_KEY = import.meta.env.PUBLIC_STADIA_API_KEY;
// Custom "Alidade Smooth, no labels" style. Its tiles/sprite are served by
// Stadia (keyless on localhost); transformRequest appends the API key in prod.
const STYLE_URL = "/data/custom_adilade_no_labels.json";

const transformRequest: maplibregl.RequestTransformFunction = (url) => {
  if (STADIA_KEY && url.includes("stadiamaps.com")) {
    return {
      url: `${url}${url.includes("?") ? "&" : "?"}api_key=${STADIA_KEY}`,
    };
  }
  return { url };
};

// Canvas resolution cap (see the pixelRatio prop below).
const MAX_PIXEL_RATIO = 2;

// Nearest dock to a point, by straight-line distance (equirectangular, plenty
// at city scale).
function nearestStation<T extends { lon: number; lat: number }>(
  stations: T[],
  lon: number,
  lat: number,
): T | null {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best: T | null = null;
  let bestD = Infinity;
  for (const s of stations) {
    const d = ((s.lon - lon) * cosLat) ** 2 + (s.lat - lat) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

// The searched address, as a label on the map: the station bubble's shape
// (pill + tail, tip on the spot) in a quiet gray, so it reads as "you are here"
// and never as a dock. Street part only ("350 5th Avenue"), the rest of the
// label is the city and country.
function addressPin(label: string): maplibregl.Marker {
  const el = document.createElement("div");
  el.className = "pointer-events-none flex flex-col items-center";
  const pill = document.createElement("div");
  pill.className =
    "rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-gray-700 shadow-md ring-1 ring-black/10";
  pill.textContent = label.split(",")[0].trim();
  const tail = document.createElement("div");
  tail.className =
    "h-0 w-0 border-x-[5px] border-t-[6px] border-x-transparent border-t-gray-100";
  el.append(pill, tail);
  return new maplibregl.Marker({ element: el, anchor: "bottom" });
}

// One react-query client for the whole island.
const queryClient = new QueryClient();

type StationProperties = {
  station_id: string;
  name: string;
  borough?: string; // added by scripts/build-data.mjs
};

export default function MapComponent({
  serverData,
}: {
  serverData: FeatureCollection<Point, StationProperties>;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <MapView serverData={serverData} />
    </QueryClientProvider>
  );
}

function MapView({
  serverData,
}: {
  serverData: FeatureCollection<Point, StationProperties>;
}) {
  const mapRef = useRef<MapRef>(null);
  const [intro, setIntro] = useState(false); // intro ripple already played?
  const [splash, setSplash] = useState(true); // IntroOverlay open? (on first load, or via the corner dot)
  useEffect(() => {
    useMapStore.setState({ openIntro: () => setSplash(true) });
    return () => useMapStore.setState({ openIntro: null });
  }, []);
  const markerRef = useRef<maplibregl.Marker>(null);
  const docksRef = useRef<DockController>(null);
  const tripsRef = useRef<TripLines>(null);
  const shedsRef = useRef<WalkshedLayer>(null);
  const storyRef = useRef<StoryController>(null);

  const features = useMemo(
    () =>
      serverData.features.map((f) => {
        const id = f.properties.station_id;
        const name = f.properties.name;
        const [lon, lat] = f.geometry.coordinates;
        return { id, name, lon, lat };
      }),
    [serverData],
  );
  const coords: Map<string, [number, number]> = useMemo(
    () => new Map(features.map((s) => [s.id, [s.lon, s.lat]])),
    [features],
  );
  const stationsByName = useMemo(
    () => new Map(features.map((f) => [f.name, f])),
    [features],
  );
  const boroughs = useMemo(
    () =>
      new Map(
        serverData.features.map((f) => [
          f.properties.station_id,
          f.properties.borough ?? null,
        ]),
      ),
    [serverData],
  );
  const boroughOf = useCallback(
    (id: string) => boroughs.get(id) ?? null,
    [boroughs],
  );

  // Same docks the controller drives, but in React's hands — the bubble layer is
  // DOM, so it needs the list (names included) rather than a map source.
  const [stations, setStations] = useState<StationPoint[]>([]);
  const selectStation = useSelectStation();
  const resetMap = useResetMap();
  const { setMap, setDocks, setStory } = useMapStore();

  // Discrete control state lives in the store; server data in react-query.
  const selected = useApp((s) => s.selected);
  const phase = useApp((s) => s.phase);
  const layers = useApp((s) => s.layers);
  const exploring = useApp((s) => s.exploring);

  const reachQuery = useReach(selected?.id ?? null);
  const routesQuery = useRoutes(selected?.id ?? null);
  const walkshedQuery = useWalkshed(selected?.id ?? null);

  const isMobile = useIsMobile();

  // Ripple the whole station field in, once stations + layer are both ready.
  const playIntro = useCallback(() => {
    const docks = docksRef.current;
    const map = mapRef.current;
    if (intro || !docks || !map?.getLayer(DOCKS_LAYER)) return;
    setIntro(true);
    docks.appearAll(FULL_VIEW.center);
    docks.start();
  }, []);

  const handleMapLoad = useCallback(async (event: MapLibreEvent) => {
    const map = event.target;

    // load icon
    loadDockIcon(map);

    // set up controllers
    docksRef.current = new DockController(map);
    // Sheds before trips, so the trip lines stack on top (both sit under docks).
    shedsRef.current = new WalkshedLayer(map);
    tripsRef.current = new TripLines(map);
    storyRef.current = new StoryController(
      map,
      tripsRef.current,
      docksRef.current,
      shedsRef.current,
      (id) => coords.get(id) ?? null,
      () => useApp.getState().selected?.id ?? null,
    );

    // Publish the imperative objects so hooks (selectStation, resetMap) can
    // reach them from anywhere without prop-drilling a ref.
    setMap(map);
    setDocks(docksRef?.current);
    setStory(storyRef?.current);

    docksRef.current?.setStations(features);
    setStations(features);

    // start intro
    storyRef.current?.showIntro();
    playIntro();
  }, []);

  const handleClick = useCallback(
    (e: MapLayerMouseEvent) => {
      // Bubbles are DOM markers inside the map container, so a click on one
      // also lands here after the bubble has handled it — by which time exploring
      // has already switched off, and this would restart the story. Only clicks
      // on the canvas itself are the map's to handle.
      if (e.originalEvent.target !== e.target.getCanvas()) return;
      const station = toStation(e.features?.[0]);
      if (!station) return;
      const { phase, exploring, switchStation } = useApp.getState();
      // While exploring (far step, toggled on) a click swaps the origin in place
      // — its finished far view, no restart. In the intro it starts the story.
      // Mid-story the field is hidden, so there's nothing else to pick.
      if (exploring) {
        switchStation({ id: station.id, name: station.name });
      } else if (phase === "intro") {
        selectStation(station);
      }
    },
    [selectStation],
  );

  const handleMouseMove = useCallback((e: MapLayerMouseEvent) => {
    // Bubbles live inside the canvas container, so MapLibre still reports
    // mousemove over one — with no dock under that pixel, since the bubble
    // hangs above its dot. Leave the hover alone there: the bubble is the
    // hovered dock's own label, and clearing it would yank it out from under
    // the pointer. (Pins were tall enough to mask this; dots aren't.)
    if (e.originalEvent.target !== e.target.getCanvas()) return;
    // A tap sends a synthetic mousemove first. Treating it as a hover would put
    // the name bubble up, and iOS Safari then drops the tap's click (see
    // pointer.ts) — the dock would need a second tap to pick.
    if (!pointerCanHover()) return;
    // Pointer over anything pickable (dots, their hit pads, pins).
    e.target.getCanvas().style.cursor = e.features?.length ? "pointer" : "";
    const id = e.features?.[0]?.properties?.station_id;
    useHover.getState().setHovered(typeof id === "string" ? id : null);
  }, []);

  const handleMouseLeave = useCallback((e: MapLayerMouseEvent) => {
    e.target.getCanvas().style.cursor = "";
    useHover.getState().setHovered(null);
  }, []);

  // Drop the address pin (new search, cleared search, start over).
  const clearPin = useCallback(() => {
    markerRef.current?.remove();
    markerRef.current = null;
  }, []);
  useEffect(() => {
    useMapStore.setState({ clearAddressPin: clearPin });
    return () => useMapStore.setState({ clearAddressPin: null });
  }, [clearPin]);

  const handleSelect = useCallback((result: Suggestion) => {
    if (result.id && result.label && result.lon && result.lat) {
      // A search is a fresh start: either way it ends in a pick, and
      // selectStation resets the story and eases the camera onto the dock.
      clearPin();

      if (result.type === "station") {
        mapRef.current?.flyTo({
          center: [result.lon, result.lat],
          zoom: 16,
          duration: 800,
        });
        const actualStation = stationsByName.get(result.stationName ?? "");
        if (actualStation) {
          selectStation({
            id: actualStation.id,
            name: actualStation.name,
            lon: actualStation.lon,
            lat: actualStation.lat,
          });
        }
      } else {
        // An address picks its nearest dock (straight-line) straight away —
        // people landing on their address didn't realise they then had to pick
        // one. The address stays labelled on the map, through the story and
        // through "select a different station", so it's clear where the docks
        // are relative to it. A new search, clearing the search or starting
        // over drops it.
        const nearest = nearestStation(features, result.lon, result.lat);
        if (!nearest) return;
        markerRef.current = addressPin(result.label)
          .setLngLat([result.lon, result.lat])
          .addTo(mapRef.current!.getMap());
        selectStation(nearest);
      }
    }
  }, []);

  // clean up controllers on unmount
  useEffect(() => {
    return () => {
      storyRef.current?.dispose();
      docksRef.current?.dispose();
      tripsRef.current?.dispose();
    };
  }, []);

  // New pick (or deselect) → reset the per-pick latch so the next pick re-applies
  // origin styling from a clean slate; clear the trip lines on deselect.
  useEffect(() => {
    storyRef.current?.resetPick();
    shedsRef.current?.setData(null);
    // Also on a far-step switch: drop the old origin's lines rather than leave
    // them up while the new routes load.
    tripsRef.current?.clear();
  }, [selected]);

  // Landing on a step paints its static resting frame. Draw-out animations are
  // triggered separately by the UI's play buttons (story.playNear/playFar).
  useEffect(() => {
    const story = storyRef.current;
    if (!story) return;
    switch (phase) {
      case "intro":
        story.showIntro();
        break;
      case "selected":
        story.showOrigin();
        break;
      case "near":
      case "reflect": // the near draw-out stays up until the far one plays
        story.holdNear();
        break;
      case "far":
        story.holdFar(layers, exploring);
        break;
    }
  }, [phase, layers, exploring]);

  // Routes for the pick arrived → hand them to the trip lines so they're ready
  // to draw when the UI triggers a step. A station with no routes file (data
  // null) simply has nothing to animate.
  useEffect(() => {
    if (!selected || !routesQuery.isSuccess) return;
    const routes = routesQuery.data;
    if (!routes) return;
    tripsRef.current?.show(routes);
    // show() resets the tiers to hidden. Normally the next step paints them, but
    // a far-step switch stays put — so repaint its resting frame now.
    const { phase, layers, exploring } = useApp.getState();
    if (phase === "far") storyRef.current?.holdFar(layers, exploring);
  }, [selected, routesQuery.isSuccess, routesQuery.data]);

  // Walkshed for the pick arrived → load it; the story decides when it shows.
  useEffect(() => {
    if (!selected || !walkshedQuery.isSuccess) return;
    shedsRef.current?.setData(walkshedQuery.data);
    // A far-step switch (exploring) is framed by FinalPanel, which comes back
    // up for the new origin.
  }, [selected, walkshedQuery.isSuccess, walkshedQuery.data]);

  const reach = reachQuery.data;
  const counts: Record<number, number> | null = reach
    ? { 13: reach["13"].length, 45: reach["45"].length }
    : null;
  const error = reachQuery.error
    ? reachQuery.error instanceof Error
      ? reachQuery.error.message
      : String(reachQuery.error)
    : null;

  const [ref, { height }] = useMeasure();
  // The card only comes up while exploring (see ExploreHint): the story's map
  // keys live in its panels.
  const showCard = phase === "far" && exploring;

  return (
    <>
      {/* Full-screen map behind everything. */}
      <div className="fixed inset-0">
        <div className="h-full w-full">
          <MaplibreMap
            ref={mapRef}
            // Dots and pins are both pickable: the intro's city view and the
            // far-step camera while exploring both sit below the pin gate, so
            // the dots are the only target there. Mid-story handleClick ignores
            // picks anyway, and StationBubble gates the hover label on the field.
            interactiveLayerIds={[
              DOCKS_HIT_LAYER,
              DOCKS_LAYER,
              DOCKS_ICON_LAYER,
            ]}
            mapStyle={STYLE_URL}
            initialViewState={{
              latitude: FULL_VIEW.center[1],
              longitude: FULL_VIEW.center[0],
              zoom: FULL_VIEW.zoom,
            }}
            padding={{ top: 0, bottom: 0, left: 0, right: 0 }}
            transformRequest={transformRequest}
            onLoad={handleMapLoad}
            onClick={handleClick}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
            // 3× phones would otherwise render 2.25× the pixels of 2× for a
            // difference nobody can see — and the draw-out repaints the whole
            // canvas (map + trip lines, interleaved) every frame.
            pixelRatio={
              typeof window === "undefined"
                ? 1
                : Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO)
            }
            dragRotate={false}
            touchPitch={false}
            // Attribution is placed by hand below: bottom-right on desktop as
            // usual, top-right and folded to its ⓘ on a phone, where the
            // bottom belongs to the search bar, the legend card and the
            // control bar.
            attributionControl={false}
          >
            <AttributionControl
              key={isMobile ? "top-right" : "bottom-right"}
              position={isMobile ? "top-right" : "bottom-right"}
              compact={isMobile}
            />
            {/* Edge of the service area. First of ours, so the walksheds and
                trip lines (inserted under the docks on load) and the docks
                themselves all stack above it. */}
            <Source id="coverage" type="geojson" data={COVERAGE_URL}>
              <Layer
                id="coverage-outline"
                type="line"
                paint={{
                  "line-color": COVERAGE_LINE_COLOR,
                  "line-width": COVERAGE_LINE_WIDTH,
                  "line-dasharray": COVERAGE_LINE_DASH,
                }}
              />
            </Source>
            <Source
              id={DOCKS_SOURCE}
              type="geojson"
              data="/stations.geojson"
              promoteId="station_id"
              maxzoom={13}
              buffer={512}
            >
              {/* Hit target first so it renders beneath the visible dot. */}
              <Layer
                id={DOCKS_HIT_LAYER}
                type="circle"
                paint={stationHitPaint()}
              />
              <Layer id={DOCKS_LAYER} type="circle" paint={stationPaint(0)} />
            </Source>
            <Source
              id={DOCKS_PIN_SOURCE}
              type="geojson"
              data="/stations.geojson"
            >
              <Layer
                id={DOCKS_ICON_LAYER}
                type="symbol"
                minzoom={ZOOM_CIRCLE}
                maxzoom={ZOOM_BUBBLE_FULL}
                layout={stationIconLayout()}
                paint={stationIconPaint()}
              />
            </Source>
          </MaplibreMap>
        </div>
        {/* Orientation labels, up in every phase (Landmarks.tsx). */}
        <Landmarks />
        {/* The dock's third look — DOM markers, zoom-gated (StationBubble.tsx). */}
        <StationBubbles stations={stations} />
      </div>

      <div className="fixed inset-0 pointer-events-none">
        {/* The card column: top-left, clear of the logo button. On a phone it
            sits full-width at the bottom instead — the search bar in the intro,
            the explore hint on the far step (they never show together). */}
        <div className="fixed inset-x-3 bottom-6 flex flex-col gap-3 md:static md:m-4 md:ml-16 md:w-md"
        >
          {/* The intro is just the search bar — the pitch lives in IntroOverlay. */}
          {phase !== "intro" && <Narrator boroughOf={boroughOf} />}
          {/* The map key, only on the two steps that have one, titled with the
              picked station's name. */}
          <AnimatePresence>
            {showCard && (
              <motion.div
                key="card"
                initial={{ opacity: 0, y: -8 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  height: height > 0 ? height + (isMobile ? 16 : 24) : "auto",
                }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ type: "spring", stiffness: 300, damping: 30 }}
                style={{ overflow: "hidden" }}
                className="pointer-events-auto w-full max-w-full rounded-xl bg-white/85 px-3 py-2 shadow-lg backdrop-blur md:w-fit md:px-4 md:py-3"
              >
                <div ref={ref} className="flex flex-col gap-1.5">
                  {/* Station name + clear, desktop only: on a phone the card
                      has no width to spare, and Back on the first step already
                      returns to the start. */}
                  {selected && (
                    <div className="hidden items-center justify-between gap-3 md:flex">
                      <h2
                        className="text-xs font-bold leading-tight"
                        style={{ color: BRAND_ORANGE }}
                      >
                        {selected.name}
                      </h2>
                      {/* Clear: drop the pick and go back to the start. */}
                      <button
                        type="button"
                        aria-label="Clear station and start over"
                        title="Clear station"
                        className="-mr-1 flex size-5 cursor-pointer items-center justify-center rounded-full text-gray-400 hover:bg-gray-200/70 hover:text-gray-700"
                        onClick={resetMap}
                      >
                        <X className="size-3.5" strokeWidth={2.5} />
                      </button>
                    </div>
                  )}
                  <ExploreHint />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {phase === "intro" && (
            <SearchBar
              mapCenter={mapRef.current?.getCenter()}
              onSelect={handleSelect}
              onClear={clearPin}
            />
          )}
        </div>
      </div>

      {/* Always-on way back to the intro screen, menu-button sized. The card
          column starts at ml-16 to clear it. */}
      {!splash && (
        <button
          aria-label="About this map"
          title="About this map"
          // 38px + a 2px ring = 42px, the search bar's height (py-2.5 + text-sm
          // line + 1px borders); inset 2px so the ring's outer edge lines up
          // with the bar's top at 16px.
          className="fixed left-[18px] top-[18px] z-20 size-[38px] cursor-pointer rounded-full bg-white shadow-lg ring-2 ring-white transition-transform hover:scale-110"
          onClick={() => setSplash(true)}
        >
          {/* TA mark: the arrow is a cut-out, so the white button shows through. */}
          <img src="/ta-logo-mark.svg" alt="" className="size-full" />
        </button>
      )}

      {/* Org mark, bottom-left (MapLibre's attribution owns bottom-right). */}
      <a
        href="https://www.transalt.org"
        target="_blank"
        rel="noopener noreferrer"
        className="fixed bottom-3 left-3 hidden rounded-md bg-white/85 px-2 py-1.5 shadow-sm backdrop-blur md:block"
      >
        <img
          src="/ta_logo_RGB_REFRESH_transparent.webp"
          alt="Transportation Alternatives"
          className="h-6 w-auto"
        />
      </a>

      <AnimatePresence>
        {splash && (
          <IntroOverlay
            onDismiss={() => setSplash(false)}
            search={
              <SearchBar
                mapCenter={mapRef.current?.getCenter()}
                onSelect={(result) => {
                  handleSelect(result);
                  setSplash(false);
                }}
                onClear={clearPin}
              />
            }
          />
        )}
      </AnimatePresence>
    </>
  );
}
