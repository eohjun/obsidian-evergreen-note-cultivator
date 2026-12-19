import { BaseProvider } from './base-provider';
import type { LLMProviderType } from '../../domain/interfaces/llm-provider.interface';
import type { LLMMessage, LLMResponse, LLMGenerateOptions } from '../../domain/interfaces/llm-provider.interface';
import { buildGeminiBody, parseGeminiResponse, getGeminiHeaders, getGeminiGenerateUrl } from 'obsidian-llm-shared';

export class GeminiProvider extends BaseProvider {
  readonly providerType: LLMProviderType = 'gemini';
  readonly name = 'Google Gemini';

  async testApiKey(apiKey: string): Promise<boolean> {
    try {
      const json = await this.makeRequest<Record<string, unknown>>({
        url: `${this.config.endpoint}/models`,
        headers: getGeminiHeaders(apiKey),
        method: 'GET',
      });
      return Array.isArray((json as { models?: unknown }).models);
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
      const body = buildGeminiBody(messages, model, {
        maxTokens: options?.maxTokens,
        temperature: options?.temperature,
      });

      const url = getGeminiGenerateUrl(model);

      const json = await this.makeRequest<Record<string, unknown>>({
        url,
        method: 'POST',
        headers: getGeminiHeaders(this.apiKey),
        body: JSON.stringify(body),
      });

      const result = parseGeminiResponse(json);
      return this.toResponse(result, model);
    } catch (error) {
      return this.handleError(error);
    }
  }
}
