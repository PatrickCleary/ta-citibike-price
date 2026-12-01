import { motion } from "motion/react";
import { ArrowUpRight } from "lucide-react";
import { useApp } from "../lib/store";
import { LINE } from "./StoryOverlay";
import StoryPanel, { PANEL_PRIMARY } from "./StoryPanel";
import { Legend } from "./Legend";
import {
  CompareCopy,
  FINAL_COPY,
  TAKE_ACTION_URL,
  useIconicReach,
} from "./StoryCopy";

// After the far draw-out, the story's close: both tiers' counts (the map key,
// which also toggles each tier's lines and shed), the iconic places the
// capped ride reaches, the pitch, and Take action. "Try another station"
// hands the map back for picking a new origin in place (exploring); the panel
// returns for whichever dock is picked.
export default function FinalPanel() {
  const layers = useApp((s) => s.layers);
  const setLayers = useApp((s) => s.setLayers);
  const setExploring = useApp((s) => s.setExploring);
  const iconic = useIconicReach();

  return (
    <StoryPanel tier={45} reachable={iconic} tone="far">
      <motion.div variants={LINE} className="border-b border-gray-200 pb-3">
        <Legend
          steps={["near", "far"]}
          layers={layers}
          onToggle={(k) => setLayers({ ...layers, [k]: !layers[k] })}
        />
      </motion.div>
      <motion.div
        variants={LINE}
        className="flex flex-col gap-4"
      >
        <CompareCopy />
      </motion.div>
      <motion.div
        variants={LINE}
        className="text-base leading-relaxed text-gray-700 md:text-lg"
      >
        {FINAL_COPY}
      </motion.div>
      <motion.div
        variants={LINE}
        className="flex flex-col items-stretch gap-3 md:flex-row md:items-center md:gap-5"
      >
        <a
          href={TAKE_ACTION_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={PANEL_PRIMARY.replace("mt-1 ", "")}
        >
          Take action
          <ArrowUpRight size={18} />
        </a>
        <button
          type="button"
          className="cursor-pointer self-center text-sm text-gray-600 underline underline-offset-2 hover:text-gray-900"
          onClick={() => setExploring(true)}
        >
          or try another station
        </button>
      </motion.div>
    </StoryPanel>
  );
}
