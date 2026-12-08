import { invoke } from "@tauri-apps/api/core";

export interface TokenPricing {
  /** USD per 1,000,000 input (audio/text) tokens. */
  inputPerMillion: number;
  /** USD per 1,000,000 output tokens. */
  outputPerMillion: number;
}

export interface BudgetSettings {
  /** Maximum estimated USD spend allowed per calendar month (0 = unlimited). */
  monthlyLimitUsd: number;
  pricing: TokenPricing;
}

export interface UsageSummary {
  month: string;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
  requests: number;
}

export const DEFAULT_BUDGET: BudgetSettings = {
  monthlyLimitUsd: 10,
  // Conservative default matching Gemini Pro tier rates; editable in UI.
  pricing: {
    inputPerMillion: 1.25,
    outputPerMillion: 10.0,
  },
};

export function currentMonthKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function estimateCostUsd(
  inputTokens: number,
  outputTokens: number,
  pricing: TokenPricing,
): number {
  const inCost = (Math.max(0, inputTokens) / 1_000_000) * Math.max(0, pricing.inputPerMillion);
  const outCost = (Math.max(0, outputTokens) / 1_000_000) * Math.max(0, pricing.outputPerMillion);
  return inCost + outCost;
}

export function isBudgetExceeded(spentUsd: number, limitUsd: number): boolean {
  return limitUsd > 0 && spentUsd >= limitUsd;
}

export function remainingBudgetUsd(spentUsd: number, limitUsd: number): number {
  if (limitUsd <= 0) return Infinity;
  return Math.max(0, limitUsd - spentUsd);
}

export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export const getMonthlyUsage = (month: string): Promise<UsageSummary> =>
  invoke("usage_get_month", { month });

export const addMonthlyUsage = (
  month: string,
  inputTokens: number,
  outputTokens: number,
  estimatedUsd: number,
): Promise<UsageSummary> =>
  invoke("usage_add", { month, inputTokens, outputTokens, estimatedUsd });

export const resetMonthlyUsage = (month: string): Promise<UsageSummary> =>
  invoke("usage_reset_month", { month });
