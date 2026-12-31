import type { Variant } from "./types";

export interface QualityChoice {
  variant: Variant;
  bytes: number;
  fitsDailyBudget: boolean;
  fitsSafely: boolean;
}

export interface QualityAdvice {
  recommended: Variant | null;
  recommendedBytes: number;
  remainingBytes: number;
  choices: QualityChoice[];
  note: string;
}

export function estimateVariantBytes(variant: Variant, durationSec: number): number {
  return Math.round(((variant.videoKbps + variant.audioKbps) * 1000 * durationSec) / 8);
}

// Recommends a quality from the remaining daily data budget.
// Policy: pick the highest quality that fits in half of the remaining budget (leaves room for the rest of the day).
// If none fits in half, pick the highest that fits in the full remaining budget. If none fits, recommend the lowest.
// The recommendation is only advice: the student always makes the final choice in the UI.
export function adviseQuality(
  variants: Variant[],
  durationSec: number,
  dailyBudgetBytes: number,
  usedTodayBytes: number
): QualityAdvice {
  const remainingBytes = Math.max(0, dailyBudgetBytes - usedTodayBytes);
  const sorted = [...variants].sort((a, b) => b.height - a.height);
  const choices: QualityChoice[] = sorted.map((variant) => {
    const bytes = estimateVariantBytes(variant, durationSec);
    return {
      variant,
      bytes,
      fitsDailyBudget: bytes <= remainingBytes,
      fitsSafely: bytes <= remainingBytes * 0.5,
    };
  });

  let pick = choices.find((c) => c.fitsSafely);
  let note = "Fits in half of your remaining data for today.";
  if (!pick) {
    pick = choices.find((c) => c.fitsDailyBudget);
    note = "This quality uses most of your remaining data for today.";
  }
  if (!pick) {
    pick = choices[choices.length - 1];
    note = "This lecture alone needs more than your remaining data for today. Consider a higher daily limit or Wi-Fi.";
  }
  return {
    recommended: pick ? pick.variant : null,
    recommendedBytes: pick ? pick.bytes : 0,
    remainingBytes,
    choices,
    note,
  };
}
