import { BaseProvider } from './base-provider';
import type { LLMProviderType } from '../../domain/interfaces/llm-provider.interface';
import type { LLMMessage, LLMResponse, LLMGenerateOptions } from '../../domain/interfaces/llm-provider.interface';
import { buildOpenAIBody, getOpenAIHeaders, parseOpenAIResponse } from 'obsidian-llm-shared';

export class OpenAIProvider extends BaseProvider {
  readonly providerType: LLMProviderType = 'openai';
  readonly name = 'OpenAI';

  async testApiKey(apiKey: string): Promise<boolean> {
    try {
      const json = await this.makeRequest<Record<string, unknown>>({
        url: `${this.config.endpoint}/models`,
        method: 'GET',
        headers: getOpenAIHeaders(apiKey),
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
      const body = buildOpenAIBody(messages, model, {
        maxTokens: options?.maxTokens,
        temperature: options?.temperature,
      });

      const json = await this.makeRequest<Record<string, unknown>>({
        url: `${this.config.endpoint}/chat/completions`,
        method: 'POST',
        headers: getOpenAIHeaders(this.apiKey),
        body: JSON.stringify(body),
      });

      const result = parseOpenAIResponse(json);
      return this.toResponse(result, model);
    } catch (error) {
      return this.handleError(error);
    }
  }
}
