import { BaseProvider } from './base-provider';
import type { LLMProviderType } from '../../domain/interfaces/llm-provider.interface';
import type { LLMMessage, LLMResponse, LLMGenerateOptions } from '../../domain/interfaces/llm-provider.interface';
import { buildAnthropicBody, getAnthropicHeaders, parseAnthropicResponse } from 'obsidian-llm-shared';

export class ClaudeProvider extends BaseProvider {
  readonly providerType: LLMProviderType = 'claude';
  readonly name = 'Anthropic Claude';

  async testApiKey(apiKey: string): Promise<boolean> {
    try {
      const json = await this.makeRequest<Record<string, unknown>>({
        url: `${this.config.endpoint}/models`,
        method: 'GET',
        headers: getAnthropicHeaders(apiKey),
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
      const body = buildAnthropicBody(messages, model, {
        maxTokens: options?.maxTokens,
        temperature: options?.temperature,
      });

      const json = await this.makeRequest<Record<string, unknown>>({
        url: `${this.config.endpoint}/messages`,
        method: 'POST',
        headers: getAnthropicHeaders(this.apiKey),
        body: JSON.stringify(body),
      });

      const result = parseAnthropicResponse(json);
      return this.toResponse(result, model);
    } catch (error) {
      return this.handleError(error);
    }
  }
}
