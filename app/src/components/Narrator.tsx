import { useEffect, useState } from "react";
import type { StoryController } from "../lib/storyController";
import { createPortal } from "react-dom";
import { Timer } from "lucide-react";
import { useApp, type StepKey } from "../lib/store";
import { useMapStore, useSetMapInteractive } from "../lib/mapStore";
import { useChangeStation } from "../lib/mapControl";
import PickedHeader from "./PickedHeader";
import ReflectPanel from "./ReflectPanel";
import FinalPanel from "./FinalPanel";
import { rgbOf } from "./Legend";
import { AnimatePresence, motion } from "motion/react";

// Ride clock shown while trips draw out: counts 0:00 → the tier's budget,
// reaching it exactly as the last trip docks. Scaled to the draw-out rather than
// literal ride time (a few routes run past their tier's minutes), so it always
// lands on 13:00 / 45:00. Polls the story each frame; only this re-renders.
const CLOCK_MINUTES: Record<StepKey, number> = { near: 13, far: 45 };

function RideClock({ story }: { story: StoryController }) {
  const [p, setP] = useState(() => story.rideProgress());
  useEffect(() => {
    let raf = requestAnimationFrame(function tick() {
      setP(story.rideProgress());
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [story]);
  if (!p) return null;

  const total = CLOCK_MINUTES[p.key] * 60;
  const secs = Math.floor(Math.min(1, p.frac) * total);
  const mmss = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const [r, g, b] = rgbOf(p.key);
  return (
    <div className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-white/90 px-5 shadow-lg backdrop-blur">
      <Timer size={18} style={{ color: `rgb(${r},${g},${b})` }} />
      {/* Monospace and a fixed 5ch box, so the digits don't jitter as they
          tick or shift when the minutes reach two digits. */}
      <span className="min-w-[5ch] font-mono text-lg font-semibold text-gray-900">
        {mmss}
      </span>
    </div>
  );
}

// After each draw-out the finished map sits for this long with nothing over it
// before the story moves on: the near step to the reflect panel, the far step
// to the final panel.
const SETTLE_MS = 2000;

// The story's on-screen pieces, all portalled to body: the question before the
// near draw-out (PickedHeader), the panel after it (ReflectPanel, posing the far
// draw-out), the panel after that (FinalPanel), and the ride clock while either
// draw-out plays. Each step carries the reader on to the next by itself; the
// only things to press are the two Plays and Take action. Not mounted in the
// intro (Map.tsx shows just the search bar there).
export default function Narrator({
  boroughOf,
}: {
  boroughOf: (id: string) => string | null;
}) {
  const phase = useApp((s) => s.phase);
  const selected = useApp((s) => s.selected);
  const advance = useApp((s) => s.advance);
  const exploring = useApp((s) => s.exploring);
  const story = useMapStore((s) => s.story);
  const changeStation = useChangeStation();
  // A draw-out is running.
  const [busy, setBusy] = useState(false);
  // The selection ease (see mapControl) hasn't landed yet. Narrator mounts
  // with the pick itself, so it starts out easing; otherwise the first render
  // would flash PickedHeader up before the effect below could hold it back.
  const [easing, setEasing] = useState(
    () => useApp.getState().phase === "selected",
  );
  // The far draw-out just finished and is having its moment before the final
  // panel comes up.
  const [farSettling, setFarSettling] = useState(false);
  const setMapInteractive = useSetMapInteractive();

  // Hold the question back for the duration of the selection ease, so the dock
  // arrives first (and a draw-out can't start before the camera settles).
  useEffect(() => {
    // Only a fresh pick flies the camera; a far-step switch stays put.
    if (!selected || useApp.getState().phase !== "selected") return;
    setEasing(true);
    const id = setTimeout(
      () => setEasing(false),
      useMapStore.getState().originEaseMs,
    );
    return () => {
      clearTimeout(id);
      setEasing(false);
    };
  }, [selected?.id]);

  // The near step is just the finished draw-out: it sits for SETTLE_MS, then
  // the story moves on to the reflect panel.
  useEffect(() => {
    if (phase !== "near" || busy) return;
    const id = setTimeout(advance, SETTLE_MS);
    return () => clearTimeout(id);
  }, [phase, busy]);

  // The far step's equivalent beat, before the final panel.
  useEffect(() => {
    if (!farSettling) return;
    const id = setTimeout(() => setFarSettling(false), SETTLE_MS);
    return () => clearTimeout(id);
  }, [farSettling]);

  // Play a draw-out step, then advance to the next step once it settles.
  const play = (which: StepKey) => {
    if (!story) return;
    setBusy(true);
    // The searched address has done its job once the rides start drawing out:
    // from here the story is about the dock.
    useMapStore.getState().clearAddressPin?.();
    const done = () => {
      setBusy(false);
      advance();
      setMapInteractive(true);
      if (which === "far") setFarSettling(true);
    };
    if (which === "near") story.playNear(done);
    else story.playFar(done);
  };

  const idle = !busy;
  const showHeader = idle && phase === "selected" && !easing;
  const showReflect = idle && phase === "reflect";
  // Exploring hands the map back for picking another dock; the panel returns
  // for whichever one is picked.
  const showFinal = idle && phase === "far" && !farSettling && !exploring;

  return (
    <>
      {/* Portalled to body: a `fixed` element inside a backdrop-blurred card
          would take the card as its containing block and get pinned inside it. */}
      {createPortal(
        <AnimatePresence>
          {showHeader && selected && (
            <PickedHeader
              key="picked"
              name={selected.name}
              borough={boroughOf(selected.id)}
              onPlay={() => play("near")}
              onChangeStation={changeStation}
            />
          )}
          {showReflect && (
            <ReflectPanel key="reflect-panel" onPlay={() => play("far")} />
          )}
          {showFinal && <FinalPanel key="final-panel" />}
        </AnimatePresence>,
        document.body,
      )}
      {createPortal(
        <AnimatePresence>
          {busy && story && (
            <motion.div
              key="clock"
              className="pointer-events-none fixed inset-x-0 bottom-0 flex justify-center p-4 pb-6 md:pb-10"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.2 }}
            >
              <RideClock story={story} />
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
