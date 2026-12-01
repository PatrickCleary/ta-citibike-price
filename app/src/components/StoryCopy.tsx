import { useMemo } from "react";
import { useApp } from "../lib/store";
import { useRoutes, useWalkshed } from "../lib/queries";
import { landmarkReach } from "../lib/landmarkReach";
import type { Landmark } from "../data/landmarks";
import { Check, X } from "lucide-react";
import { COLOR_ALL, COLOR_NEAR } from "../lib/tripLines";

// The story's copy, set in the panels beside the map: the reflect step's
// (ReflectPanel) and the closing far step's (FinalPanel).

// Where the closing pitch sends people.
export const TAKE_ACTION_URL = "https://act.transalt.org/a/join-city-bike-rider-union";

// The closing pitch, above Take action.
export const FINAL_COPY = (
  <p>Riders won this. Join the City Bike Riders Union to keep it affordable.</p>
);

// The pitch for the far draw-out: the announced cap (NYC Mayor's Office and
// Lyft, Nov 23 2026), which lets the same $3.65 cover a ride of up to 45 min.
export const CAP_COPY = (
  <p>From January 19, 2027, the same $3.65 covers a ride of up to 45 minutes.</p>
);

// The reflect step grounds the shed in places: the farthest landmarks it reaches
// and the nearest it misses (landmarkReach). Both come from data that's already
// loaded for the map — the pick's walkshed and its routes file (for the origin)
// — so there's nothing extra to fetch. Until they're in, or when a pick has no
// shed, the sentence is simply left out.
export function ReflectCopy() {
  const selected = useApp((s) => s.selected);
  const walkshed = useWalkshed(selected?.id ?? null);
  const routes = useRoutes(selected?.id ?? null);
  const origin = routes.data?.origin;
  const shed = walkshed.data;
  const reach = useMemo(
    () => (shed && origin ? landmarkReach(shed, 13, origin) : null),
    [shed, origin],
  );
  const can = reach?.reachable ?? [];
  const cant = reach?.unreachable ?? [];
  return (
    <>
      <p className="text-lg leading-snug font-semibold text-gray-900 md:text-xl">
        Today, $3.65 on an electric Citi Bike buys you 13 minutes of riding.
      </p>
      {(can.length > 0 || cant.length > 0) && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          {can.length > 0 && <ReachList title="Within reach" list={can} mark="near" />}
          {cant.length > 0 && <ReachList title="Out of reach" list={cant} mark="out" />}
        </div>
      )}
    </>
  );
}

// A column of named places: a small header, then each place with its mark —
// a check in the draw-out's colour (orange for today's ride, indigo for the
// capped one) or a grey X for out of reach — and its map emoji, so the list
// and the labels on the map read as the same places.
const rgb = ([r, g, b]: readonly number[]) => `rgb(${r},${g},${b})`;

const MARKS = {
  near: { Icon: Check, color: rgb(COLOR_NEAR), label: "Reachable:" },
  far: { Icon: Check, color: rgb(COLOR_ALL), label: "Reachable:" },
  out: { Icon: X, color: "rgb(156,163,175)", label: "Out of reach:" },
} as const;

function ReachList({
  title,
  list,
  mark,
}: {
  title: string;
  list: Landmark[];
  mark: keyof typeof MARKS;
}) {
  const { Icon, color, label } = MARKS[mark];
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium tracking-wide text-gray-500 uppercase">
        {title}
      </h3>
      <ul className="flex flex-col gap-1 text-sm leading-snug">
        {list.map((l) => (
          <li
            key={l.id}
            className={`flex items-start gap-1.5 ${mark === "out" ? "text-gray-500" : "text-gray-900"}`}
          >
            <Icon
              aria-label={label}
              size={14}
              strokeWidth={3}
              className="mt-[3px] shrink-0"
              style={{ color }}
            />
            <span>
              {l.emoji && (
                <span aria-hidden="true" className="mr-1">
                  {l.emoji}
                </span>
              )}
              {l.name}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The far step does the same for the ≤45-minute shed, but only with the
// iconic (tier 1) landmarks, farthest first — the places that make the
// capped ride feel like a different city. Shared with FinalPanel, which
// highlights the same places on the map.
export function useIconicReach(): Landmark[] {
  const selected = useApp((s) => s.selected);
  const walkshed = useWalkshed(selected?.id ?? null);
  const routes = useRoutes(selected?.id ?? null);
  const origin = routes.data?.origin;
  const shed = walkshed.data;
  return useMemo(
    () =>
      shed && origin
        ? landmarkReach(shed, 45, origin, { only: (l) => l.tier === 1 }).reachable
        : [],
    [shed, origin],
  );
}

export function CompareCopy() {
  const iconic = useIconicReach();
  return (
    <>
      <p className="text-lg leading-snug font-semibold text-gray-900 md:text-xl">
        Same $3.65, more than three times the ride.
      </p>
      {iconic.length > 0 && (
        <ReachList title="Within reach under the cap" list={iconic} mark="far" />
      )}
    </>
  );
}
