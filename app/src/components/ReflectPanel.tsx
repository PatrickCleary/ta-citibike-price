import { useMemo } from "react";
import { motion } from "motion/react";
import { Play } from "lucide-react";
import { useApp } from "../lib/store";
import { useRoutes, useWalkshed } from "../lib/queries";
import { landmarkReach } from "../lib/landmarkReach";
import { LINE } from "./StoryOverlay";
import StoryPanel, { PANEL_PRIMARY } from "./StoryPanel";
import { Legend } from "./Legend";
import { ReflectCopy, CAP_COPY } from "./StoryCopy";

// After the near draw-out: the count it reached (the map key), where that gets
// you and where it doesn't, what the same $3.65 buys once the cap starts, and
// Play for the far draw-out.
export default function ReflectPanel({ onPlay }: { onPlay: () => void }) {
  const selected = useApp((s) => s.selected);
  const shed = useWalkshed(selected?.id ?? null).data;
  const origin = useRoutes(selected?.id ?? null).data?.origin;
  // Same call ReflectCopy makes, so the map highlights exactly what it names.
  const reach = useMemo(
    () => (shed && origin ? landmarkReach(shed, 13, origin) : null),
    [shed, origin],
  );

  return (
    <StoryPanel
      tier={13}
      reachable={reach?.reachable ?? []}
      unreachable={reach?.unreachable ?? []}
      tone="near"
    >
      <motion.div variants={LINE} className="border-b border-gray-200 pb-3">
        <Legend steps={["near"]} />
      </motion.div>
      <motion.div
        variants={LINE}
        className="flex flex-col gap-4"
      >
        <ReflectCopy />
      </motion.div>
      {/* What changes with the cap, and Play to see it: one block, set off
          from today's reach by the same rule that sits under the legend. */}
      <motion.div
        variants={LINE}
        className="flex flex-col gap-3 border-t border-gray-200 pt-4"
      >
        <div className="text-base leading-relaxed text-gray-700 md:text-lg">
          {CAP_COPY}
        </div>
        <button
          type="button"
          autoFocus
          className={PANEL_PRIMARY}
          onClick={onPlay}
        >
          <Play size={18} fill="currentColor" />
          Play
        </button>
      </motion.div>
    </StoryPanel>
  );
}
