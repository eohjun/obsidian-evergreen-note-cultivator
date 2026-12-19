import { BaseProvider } from './base-provider';
import type { LLMProviderType } from '../../domain/interfaces/llm-provider.interface';
import type { LLMMessage, LLMResponse, LLMGenerateOptions } from '../../domain/interfaces/llm-provider.interface';
import { buildGrokBody, getGrokHeaders, parseGrokResponse } from 'obsidian-llm-shared';

export class GrokProvider extends BaseProvider {
  readonly providerType: LLMProviderType = 'grok';
  readonly name = 'xAI Grok';

  async testApiKey(apiKey: string): Promise<boolean> {
    try {
      const json = await this.makeRequest<Record<string, unknown>>({
        url: `${this.config.endpoint}/models`,
        method: 'GET',
        headers: getGrokHeaders(apiKey),
      });
      return Array.isArray((json as { data?: unknown }).data);
    } catch {
      return false;
    }
  }

  async generate(messages: LLMMessage[], options?: LLMGenerateOptions): Promise<LLMResponse> {
    if (!this.isAvailable()) {
      return { success: false, content: '', error: 'API 키가 설정되지 않았습니다.' };
    }

    try {
      const model = this.modelId;
      const body = buildGrokBody(messages, model, {
        reasoningEffort: this.reasoningEffort,
        maxTokens: options?.maxTokens,
        temperature: options?.temperature,
      });

      const json = await this.makeRequest<Record<string, unknown>>({
        url: `${this.config.endpoint}/chat/completions`,
        method: 'POST',
        headers: getGrokHeaders(this.apiKey),
        body: JSON.stringify(body),
      });

      const result = parseGrokResponse(json);
      return this.toResponse(result, model);
    } catch (error) {
      return this.handleError(error);
    }
  }
}
