/**
 * Серверный адаптер DeepSeek V4.1 Flash с текстовым транспортом и JSON по промпту.
 *
 * Чат и поиск идут через один API и один ключ DeepSeek. Поиск — это
 * встроенный серверный инструмент deepseek_web_search в Chat Completions:
 * модель сама решает, когда искать, а DeepSeek выполняет поиск и возвращает
 * цитаты. Клиент не запускает поиск и не ходит в сторонние поисковики.
 * Ответ всегда запрашивается как JSON-объект:
 *   { "action": "answer", "reply": "..." }
 */

export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash';

function stripCodeFence(value) {
  return String(value ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function parseModelJson(content) {
  const raw = stripCodeFence(content);
  if (!raw) {
    return { action: 'answer', reply: '' };
  }

  const candidates = [raw];
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    candidates.push(raw.slice(start, end + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Попробуем следующий вариант или вернём текст как есть.
    }
  }

  // Модель ответила обычным текстом — это всё ещё безопасный ответ.
  return { action: 'answer', reply: raw };
}

function buildUrl(baseUrl) {
  return `${String(baseUrl).replace(/\/+$/u, '')}/chat/completions`;
}

async function requestCompletion({
  fetchImpl,
  url,
  apiKey,
  model,
  system,
  messages,
  timeoutMs,
  webSearch,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = {
      model,
      messages: [{ role: 'system', content: system }, ...messages],
      // Web tools and high safety require text transport; the prompt still asks for JSON.
      response_format: { type: 'text' },
      // Ищем в неразмышляющем режиме: так работает обычный веб-поиск DeepSeek.
      thinking: { type: 'disabled' },
      // Для публичного сайта включаем встроенную проверку безопасности.
      safety_check: { level: 'high' },
      temperature: 0.2,
      stream: false,
    };
    if (webSearch) {
      body.tools = [{ type: 'deepseek_web_search' }];
    }

    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`DeepSeek HTTP ${response.status}`);
    }

    const payload = await response.json();
    const message = payload?.choices?.[0]?.message;
    const content = message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('DeepSeek returned an empty response');
    }
    const toolUse = payload?.usage?.server_tool_use || {};
    const usedSearch = Boolean(
      Number(toolUse.web_search_requests) > 0 ||
        Number(toolUse.web_fetch_requests) > 0 ||
        Number(toolUse.tool_search) > 0 ||
        Number(toolUse.tool_fetch) > 0 ||
        Number(toolUse.tool_image_search) > 0 ||
        message?.annotations?.length ||
        message?.server_tool_calls?.length,
    );
    return { content, usedSearch };
  } finally {
    clearTimeout(timer);
  }
}

export function createDeepSeekModel({
  apiKey = process.env.DEEPSEEK_API_KEY,
  baseUrl = process.env.DEEPSEEK_BASE_URL || DEEPSEEK_DEFAULT_BASE_URL,
  model = process.env.DEEPSEEK_MODEL || DEEPSEEK_DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 25000,
  webSearch = process.env.DEEPSEEK_WEB_SEARCH !== 'off',
} = {}) {
  const configured = Boolean(apiKey && typeof fetchImpl === 'function');
  const url = buildUrl(baseUrl);

  return {
    configured,
    model,
    supportsBuiltInSearch: configured && webSearch,
    async generate({ system, messages, tools = [] }) {
      if (!configured) {
        throw new Error('DeepSeek is not configured');
      }

      const conversation = Array.isArray(messages)
        ? messages.map((message) => ({
            role: message.role,
            content: String(message.content ?? ''),
          }))
        : [];
      const useWebSearch =
        webSearch && Array.isArray(tools) && tools.length > 0;
      const { content, usedSearch } = await requestCompletion({
        fetchImpl,
        url,
        apiKey,
        model,
        system,
        messages: conversation,
        timeoutMs,
        webSearch: useWebSearch,
      });
      const parsed = parseModelJson(content);
      const reply = parsed.reply ?? parsed.answer ?? parsed.text ?? '';
      if (!String(reply).trim()) {
        return {
          text: 'Не получилось подготовить ответ. Попробуйте ещё раз или позвоните в поддержку: 8 800 100 70 10.',
          usedSearch,
        };
      }
      return { text: String(reply), usedSearch };
    },
  };
}
