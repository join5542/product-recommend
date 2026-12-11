import { aiConfig } from './env.js';

/**
 * 调用 DeepSeek Chat Completions，强制 JSON 输出。
 * 出错时抛出异常，由调用方决定降级策略。
 */
export async function chatJSON(messages, { timeoutMs = 30000, maxTokens = 1500 } = {}) {
  const { key, baseUrl, model } = aiConfig();
  if (!key) throw new Error('AI_NOT_CONFIGURED');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`AI_HTTP_${res.status}: ${body.slice(0, 200)}`);
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('AI_EMPTY_RESPONSE');

    try {
      return JSON.parse(content);
    } catch {
      throw new Error('AI_INVALID_JSON');
    }
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('AI_TIMEOUT');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
