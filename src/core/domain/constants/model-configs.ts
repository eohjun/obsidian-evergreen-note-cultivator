import { AI_PROVIDERS, getModelConfig, migrateModelId, migrateModelSelection, type AIProviderType } from 'obsidian-llm-shared';

/**
 * Model Configurations — re-exported from obsidian-llm-shared
 *
 * obsidian-llm-shared is the single source of truth for model configs.
 * This file adds backward-compatible aliases used within this plugin.
 */

export {
  type AIProviderType,
  type AIProviderConfig,
  type ModelConfig,
  AI_PROVIDERS,
  MODEL_CONFIGS,
  getModelsByProvider,
  getModelConfig,
  getProviderConfig,
  isReasoningModel,
  getEffectiveMaxTokens,
  getThinkingConfig,
  calculateCost,
} from 'obsidian-llm-shared';

/**
 * Backward-compatible alias: getModelConfigById → getModelConfig
 */
export const getModelConfigById = getModelConfig;

export function resolveModel(provider: AIProviderType, saved?: string): string {
  return saved ? migrateModelId(provider, saved) : AI_PROVIDERS[provider].defaultModel;
}

// Mutate only explicitly mapped IDs. Keep 'none' when reloading an already migrated selection.
export function migrateSavedModels(ai?: {
  models?: Partial<Record<AIProviderType, string>>;
  grokReasoningEffort?: 'none';
}): boolean {
  if (!ai?.models) return false;
  let changed = false;
  for (const provider of Object.keys(AI_PROVIDERS) as AIProviderType[]) {
    const saved = ai.models[provider];
    if (!saved) continue;
    const selection = migrateModelSelection(provider, saved);
    if (selection.model === saved) continue;
    ai.models[provider] = selection.model;
    if (provider === 'grok') {
      if (selection.reasoningEffort) ai.grokReasoningEffort = selection.reasoningEffort;
      else delete ai.grokReasoningEffort;
    }
    changed = true;
  }
  return changed;
}
