import { detectSensitive, isOfficialUrl } from '../assistant.js';
import { isSearchAllowed } from './policy.js';

export const SEARCH_DOMAIN = 'gosuslugi.ru';
export const SEARCH_TOOL_NAME = 'search_gosuslugi';

const TRACKING_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'gclid',
  'yclid',
];

function cleanText(value, maxLength) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanOfficialUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    url.protocol = 'https:';
    url.hash = '';
    for (const param of TRACKING_PARAMS) {
      url.searchParams.delete(param);
    }
    if (!isOfficialUrl(url.toString())) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function filterOfficialResults(results, { maxResults = 5 } = {}) {
  if (!Array.isArray(results)) {
    return [];
  }

  const seen = new Set();
  const output = [];

  for (const item of results) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const url = cleanOfficialUrl(item.url);
    if (!url || seen.has(url)) {
      continue;
    }
    seen.add(url);
    output.push({
      title: cleanText(item.title, 140) || 'Официальная страница портала',
      url,
      snippet: cleanText(item.snippet ?? item.description, 320),
    });
    if (output.length >= maxResults) {
      break;
    }
  }

  return output;
}

export function buildSearchQuery(raw) {
  if (!isSearchAllowed(raw)) {
    return null;
  }

  const sensitive = detectSensitive(raw);
  let query = sensitive.found ? sensitive.redacted : String(raw ?? '');
  query = query
    .replace(/\[[^\]]*скрыт[^\]]*\]/giu, ' ')
    .replace(/(?:https?:\/\/|www\.)\S+/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);

  if (query.length < 3) {
    return null;
  }

  return `${query} site:${SEARCH_DOMAIN}`;
}

export function createSearchTool({ provider = null, maxResults = 5 } = {}) {
  const configured = Boolean(provider && typeof provider.search === 'function');

  return Object.freeze({
    name: SEARCH_TOOL_NAME,
    enabled: configured,
    async search(rawQuery) {
      const query = buildSearchQuery(rawQuery);
      if (!query) {
        return { ok: false, reason: 'blocked', query: '' };
      }
      if (!configured) {
        return { ok: false, reason: 'not_configured', query };
      }
      try {
        const response = await provider.search(query, { maxResults });
        const items = Array.isArray(response) ? response : response?.results;
        return {
          ok: true,
          query,
          results: filterOfficialResults(items, { maxResults }),
        };
      } catch {
        return { ok: false, reason: 'provider_error', query };
      }
    },
  });
}
