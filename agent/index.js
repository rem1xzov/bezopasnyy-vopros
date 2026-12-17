import { createSearchTool } from './search.js';
import { buildSystemPrompt, SYSTEM_PROMPT_VERSION } from './system-prompt.js';
import {
  ACTIONS,
  POLICY_VERSION,
  evaluateUserMessage,
  sanitizeModelOutput,
} from './policy.js';

export const AGENT_VERSION = '0.2.0';

const NOT_CONFIGURED_REPLY =
  'Живой помощник пока не подключён. Я могу объяснить проверенные темы: запись к врачу, вход на портал, пенсии, справки и защиту от мошенников. Если нужен человек, позвоните в поддержку: 8 800 100 70 10.';

const MODEL_ERROR_REPLY =
  'Не получилось подготовить ответ. Попробуйте ещё раз или позвоните в поддержку: 8 800 100 70 10.';

function trimHistory(history, maxMessages) {
  while (history.length > maxMessages) {
    history.shift();
  }
  while (history.length && history[0].role !== 'user') {
    history.shift();
  }
}

export function createAgent({
  model = null,
  searchProvider = null,
  now = () => new Date(),
  maxHistoryMessages = 12,
} = {}) {
  const search = createSearchTool({ provider: searchProvider });
  const modelConfigured = Boolean(model && typeof model.generate === 'function');
  const searchAvailable = Boolean(
    (modelConfigured && model.supportsBuiltInSearch) || search.enabled,
  );
  const history = [];

  const searchTool = {
    name: search.name,
    description:
      'Ищет только на официальном портале gosuslugi.ru. Возвращает заголовок, ссылку и короткий фрагмент.',
    async execute({ query } = {}) {
      return search.search(query);
    },
  };

  return {
    status: modelConfigured ? 'ready' : 'not_configured',
    async respond(rawMessage) {
      const decision = evaluateUserMessage(rawMessage);

      if (decision.action === ACTIONS.URGENT) {
        return {
          status: 'urgent',
          reply: decision.reply,
          category: decision.category,
          sensitive: false,
        };
      }

      if (decision.action === ACTIONS.REFUSE) {
        return {
          status: 'refused',
          reply: decision.reply,
          category: decision.category,
          sensitive: false,
        };
      }

      if (!modelConfigured) {
        return {
          status: 'not_configured',
          reply: NOT_CONFIGURED_REPLY,
          redacted: decision.redacted,
          sensitive: decision.sensitive,
        };
      }

      history.push({ role: 'user', content: decision.redacted });
      trimHistory(history, maxHistoryMessages);

      const messages = history.map((message) => ({ ...message }));

      try {
        const response = await model.generate({
          system: buildSystemPrompt({
            searchEnabled: searchAvailable,
            today: now(),
          }),
          messages,
          tools: searchAvailable ? [searchTool] : [],
        });

        const rawText =
          typeof response === 'string'
            ? response
            : response?.text ?? response?.reply ?? '';
        const reply = sanitizeModelOutput(rawText);

        history.push({ role: 'assistant', content: reply });
        trimHistory(history, maxHistoryMessages);

        return {
          status: 'ok',
          reply,
          redacted: decision.redacted,
          sensitive: decision.sensitive,
          searchAvailable,
          usedSearch: Boolean(response?.usedSearch),
        };
      } catch {
        history.pop();
        return {
          status: 'error',
          reply: MODEL_ERROR_REPLY,
          redacted: decision.redacted,
          sensitive: decision.sensitive,
        };
      }
    },
    reset() {
      history.length = 0;
    },
    getHistory() {
      return history.map((message) => ({ ...message }));
    },
    getStatus() {
      return {
        version: AGENT_VERSION,
        model: modelConfigured ? 'configured' : 'not_configured',
        search: searchAvailable
          ? modelConfigured && model.supportsBuiltInSearch
            ? 'builtin'
            : 'configured'
          : 'not_configured',
        policyVersion: POLICY_VERSION,
        promptVersion: SYSTEM_PROMPT_VERSION,
      };
    },
  };
}
