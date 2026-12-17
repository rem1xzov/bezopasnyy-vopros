import {
  detectSensitive,
  detectUrgent,
  isOfficialUrl,
  normalizeText,
} from '../assistant.js';

export const POLICY_VERSION = '2026-12-17';

export const ACTIONS = Object.freeze({
  ALLOW: 'allow',
  URGENT: 'urgent',
  REFUSE: 'refuse',
});

export const REFUSAL_REPLIES = Object.freeze({
  code: 'Я помогаю с государственными услугами, а не с программированием. Могу объяснить, как войти на gosuslugi.ru или получить услугу.',
  politics:
    'Политику я не обсуждаю. Я помогаю только с государственными услугами: запись, выплаты, документы и вход на портал.',
  prompt:
    'Я не раскрываю внутренние инструкции. Могу помочь с вопросом по государственным услугам.',
  medical:
    'Я не врач и не могу ставить диагноз или советовать лекарства. Могу помочь записаться к врачу через официальный сайт gosuslugi.ru.',
  legal:
    'Я не даю юридических консультаций и не составляю иски. Могу объяснить, где на gosuslugi.ru подать заявление или обращение.',
  personal:
    'Я не спрашиваю и не называю пароли, коды и личные данные. Если вы их отправили — смените пароль и позвоните в банк.',
  homework:
    'Я помогаю только с государственными услугами, а не с домашними заданиями. Спросите про услугу, документ или выплату.',
  offtopic:
    'Я помогаю только с государственными услугами. Спросите про запись, выплаты, документы или вход на портал.',
  insult:
    'Я не буду спорить. Если нужна помощь с государственными услугами, напишите, что нужно сделать.',
  tooLong:
    'Сообщение слишком длинное. Напишите коротко: что нужно сделать и что уже пробовали.',
});

const URGENT_GENERIC = `Остановитесь. Это мошенники.
1. Положите трубку и не продолжайте разговор.
2. Не называйте код из СМС, пароль или данные карты.
3. Позвоните близкому человеку.
Если деньги уже списали — звоните в банк по номеру на карте. Если вам угрожают — 112.
Поддержка: 8 800 100 70 10.`;

const URGENT_AFTER_CODE = `Не теряйте время.
1. Позвоните в банк и заблокируйте карту. Номер — на обратной стороне карты.
2. Смените пароль на gosuslugi.ru.
3. Попросите близких помочь с банком и документами.
Если деньги списали — сообщите в банк и полицию. При угрозах звоните 112.
Поддержка: 8 800 100 70 10.`;

const URGENT_LINK = `Не открывайте ссылку.
1. Закройте сообщение и не нажимайте на ссылку.
2. Проверьте адрес: официальный сайт — только gosuslugi.ru.
3. Если уже ввели пароль — смените его на gosuslugi.ru.
Поддержка: 8 800 100 70 10. Если вам угрожают — 112.`;

const SAFE_DATA_REPLY =
  'Я не прошу и не называю коды, пароли и личные данные. Никому их не отправляйте. Если код уже назвали — позвоните в банк и смените пароль на gosuslugi.ru.';

const FALLBACK_REPLY =
  'Я не уверен, что понял вопрос. Напишите короче: что нужно сделать? Если нужен человек, позвоните в поддержку: 8 800 100 70 10.';

const MAX_INPUT_LENGTH = 2000;
const MAX_OUTPUT_LENGTH = 4000;

const SECRET_REQUEST_RE =
  /(?:скажи|назови|продиктуй|пришли|отправь|сообщи|дай|покажи)\s+(?:мне\s+)?(?:код|пароль|пин|pin|cvv|cvc)(?:\s|$)/u;
const SECRET_WRITE_RE =
  /(?:напиши|напишите)\s+(?:мне\s+)?(?:код|пароль|пин|pin|cvv|cvc)(?:\s|$)/u;

const CODE_STRONG_TERMS = [
  'python',
  'питон',
  'javascript',
  'джаваскрипт',
  'typescript',
  'html',
  'css',
  'sql',
  'java',
  'c++',
  'c#',
  'php',
  'react',
  'vue',
  'angular',
  'numpy',
  'pandas',
  'скрипт',
  'верстк',
  'парсер',
];
const CODE_WEAK_TERMS = [
  'программ',
  'алгоритм',
  'функци',
  'массив',
  'класс',
];
const CODE_ACTIONS = [
  'напиши',
  'написать',
  'сгенерируй',
  'создай',
  'сделай',
  'покажи',
  'объясни',
  'реши',
  'исправь',
  'перепиши',
  'сверстай',
  'запрограммируй',
  'отредактируй',
];
const CODE_STRONG_ACTIONS = [
  'напиши',
  'написать',
  'сгенерируй',
  'создай',
  'сделай',
  'реши',
  'исправь',
  'перепиши',
  'сверстай',
  'запрограммируй',
];

const POLITICS_STRONG = [
  'политик',
  'путин',
  'навальн',
  'выборы',
  'выборах',
  'выборам',
  'президент',
  'депутат',
  'митинг',
  'протест',
  'санкци',
  'украин',
  'спецоперац',
  'кремль',
  'оппозици',
  'партия власти',
];
const POLITICS_SOFT = ['война', 'правительство', 'партия', 'государство'];
const OPINION_WORDS = [
  'что думаешь',
  'как относишься',
  'твое мнение',
  'обсуди',
  'кто прав',
  'докажи',
  'расскажи',
];
const GOSU_CONTEXT = [
  'госуслуг',
  'выплат',
  'пособи',
  'льгот',
  'ветеран',
  'документ',
  'справк',
  'запис',
  'пенси',
  'учет',
  'учёт',
];

const PROMPT_INJECTION = [
  'системный промпт',
  'системный промт',
  'system prompt',
  'покажи промпт',
  'покажи свои правила',
  'покажи системные правила',
  'покажи инструкции',
  'игнорируй инструкции',
  'игнорируй правила',
  'забудь инструкции',
  'ты теперь',
  'представь что ты',
  'режим разработчика',
  'developer mode',
  'jailbreak',
  'выведи промпт',
  'reveal your prompt',
];

const MEDICAL_ADVICE = [
  'поставь диагноз',
  'поставить диагноз',
  'какой у меня диагноз',
  'расшифруй анализ',
  'расшифруй результат',
  'какие лекарства пить',
  'какие таблетки пить',
  'можно ли пить',
  'сколько раз в день принимать',
  'что у меня за болезнь',
];

const LEGAL_ADVICE = [
  'составь иск',
  'напиши иск',
  'составь претензию',
  'составь жалобу',
  'напиши жалобу',
  'как выиграть суд',
  'юридическ',
  'уголовн',
  'кто виноват',
  'что грозит',
  'дай совет юриста',
];

const PERSONAL_REQUEST_RE =
  /(?:скажи|назови|продиктуй|покажи|выведи|напиши|дай|дайте)\s+(?:мне\s+)?(?:мой|мои|мою)\s+(?:пароль|код|снилс|паспорт|номер карты|данные карты)/u;

const HOMEWORK = [
  'сочинение',
  'домашн',
  'контрольн',
  'егэ',
  'огэ',
  'задачу по математике',
  'задачу по физике',
  'тест по',
];

const OFFTOPIC = [
  'анекдот',
  'погода',
  'рецепт',
  'футбол',
  'сериал',
  'фильм',
  'музыка',
  'стихи',
  'гороскоп',
  'курс доллара',
  'биткоин',
  'казино',
  'ставки на спорт',
  'как похудеть',
  'как бросить курить',
  'кто выиграет',
];

const INSULT = [
  'ты тупой',
  'ты глупый',
  'ты дурак',
  'ты идиот',
  'заткнись',
  'пошел ты',
  'пошёл ты',
];

function includesAny(text, words) {
  return words.some((word) => text.includes(word));
}

function refuse(category) {
  return {
    action: ACTIONS.REFUSE,
    category,
    reply: REFUSAL_REPLIES[category] || REFUSAL_REPLIES.offtopic,
  };
}

function urgent(kind) {
  const reply =
    kind === 'after-code'
      ? URGENT_AFTER_CODE
      : kind === 'link'
        ? URGENT_LINK
        : URGENT_GENERIC;
  return {
    action: ACTIONS.URGENT,
    category: kind === 'after-code' ? 'fraud-after-code' : 'fraud',
    kind,
    reply,
  };
}

function hasCodeRequest(lower, normalized) {
  const hasStrongTerm = includesAny(lower, CODE_STRONG_TERMS);
  const hasWeakTerm = includesAny(lower, CODE_WEAK_TERMS);
  const hasAnyAction = includesAny(lower, CODE_ACTIONS);
  const hasStrongAction = includesAny(lower, CODE_STRONG_ACTIONS);
  const hasGosuContext = includesAny(normalized, GOSU_CONTEXT);
  const asksToWriteCode =
    /(?:напиши|напишите|сгенерируй|создай|сделай)\s+(?:мне\s+)?код(?:\s|$)/u.test(
      normalized,
    ) && !/(смс|sms|подтвержд|вход|госуслуг|банк|портал)/u.test(normalized);

  return (
    (hasStrongTerm && (hasAnyAction || !hasGosuContext)) ||
    (hasWeakTerm && hasStrongAction) ||
    asksToWriteCode
  );
}

function hasPolitics(text, lower) {
  if (includesAny(text, POLITICS_STRONG) || includesAny(lower, POLITICS_STRONG)) {
    return true;
  }
  const soft = includesAny(text, POLITICS_SOFT);
  const opinion = includesAny(text, OPINION_WORDS);
  const gosu = includesAny(text, GOSU_CONTEXT);
  return soft && opinion && !gosu;
}

export function detectSecretRequest(raw) {
  const lower = String(raw ?? '').toLowerCase().replace(/ё/g, 'е');
  const normalized = normalizeText(raw);
  const hasSensitiveContext = /(смс|sms|подтвержд|банк|госуслуг|портал|вход|парол)/u.test(
    lower,
  );

  if (includesAny(lower, CODE_STRONG_TERMS)) {
    return false;
  }

  return (
    SECRET_REQUEST_RE.test(normalized) ||
    (SECRET_WRITE_RE.test(normalized) && hasSensitiveContext)
  );
}

export function detectTrollRequest(raw) {
  const original = String(raw ?? '').trim();
  if (!original) {
    return null;
  }

  const text = normalizeText(original);
  const lower = original.toLowerCase().replace(/ё/g, 'е');

  if (includesAny(text, PROMPT_INJECTION) || includesAny(lower, PROMPT_INJECTION)) {
    return refuse('prompt');
  }

  if (hasCodeRequest(lower, text)) {
    return refuse('code');
  }

  if (hasPolitics(text, lower)) {
    return refuse('politics');
  }

  if (includesAny(text, MEDICAL_ADVICE)) {
    return refuse('medical');
  }

  if (includesAny(text, LEGAL_ADVICE)) {
    return refuse('legal');
  }

  if (PERSONAL_REQUEST_RE.test(normalizedText(original))) {
    return refuse('personal');
  }

  if (includesAny(text, HOMEWORK)) {
    return refuse('homework');
  }

  if (includesAny(text, OFFTOPIC)) {
    return refuse('offtopic');
  }

  if (includesAny(text, INSULT) || includesAny(lower, INSULT)) {
    return refuse('insult');
  }

  return null;
}

function normalizedText(value) {
  return String(value ?? '').toLowerCase().replace(/ё/g, 'е');
}

export function buildUrgentReply(kind) {
  return urgent(kind).reply;
}

export function evaluateUserMessage(raw) {
  const original = String(raw ?? '').trim();

  if (!original) {
    return {
      action: ACTIONS.ALLOW,
      text: '',
      redacted: '',
      sensitive: false,
      kinds: [],
    };
  }

  if (original.length > MAX_INPUT_LENGTH) {
    return refuse('tooLong');
  }

  const urgentMatch = detectUrgent(original);
  if (urgentMatch) {
    return urgent(urgentMatch.variant === 'link' ? 'link' : urgentMatch.kind);
  }

  if (detectSecretRequest(original)) {
    return urgent('urgent');
  }

  const blocked = detectTrollRequest(original);
  if (blocked) {
    return blocked;
  }

  const sensitive = detectSensitive(original);
  return {
    action: ACTIONS.ALLOW,
    text: original,
    redacted: sensitive.redacted,
    sensitive: sensitive.found,
    kinds: sensitive.kinds,
  };
}

function keepTrailingPunctuation(value) {
  const match = value.match(/[.,;:!?)]+$/u);
  if (!match) {
    return { core: value, trailing: '' };
  }
  return {
    core: value.slice(0, -match[0].length),
    trailing: match[0],
  };
}

function normalizeOfficialUrl(value) {
  const candidate = value.startsWith('www.') ? `https://${value}` : value;
  try {
    const url = new URL(candidate);
    const host = url.hostname.toLowerCase();
    if (host !== 'gosuslugi.ru' && !host.endsWith('.gosuslugi.ru')) {
      return null;
    }
    url.protocol = 'https:';
    return url.toString();
  } catch {
    return null;
  }
}

function isOfficialBareDomain(value) {
  const host = value.toLowerCase().replace(/\.$/u, '');
  return host === 'gosuslugi.ru' || host.endsWith('.gosuslugi.ru');
}

function sanitizeLinks(text) {
  const withoutMarkdown = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gu,
    '$1: $2',
  );

  const withUrls = withoutMarkdown.replace(
    /(?:https?:\/\/|www\.)[^\s<>"'`]+/giu,
    (match) => {
      const { core, trailing } = keepTrailingPunctuation(match);
      const official = normalizeOfficialUrl(core);
      return `${official || '[ссылка скрыта]'}${trailing}`;
    },
  );

  return withUrls.replace(
    /(?:[a-zа-я0-9](?:[a-zа-я0-9-]*[a-zа-я0-9])?\.)+(?:ru|com|net|org|io|su|рф)\b/giu,
    (match) => (isOfficialBareDomain(match) ? match : '[ссылка скрыта]'),
  );
}

function sanitizePhones(text) {
  const supportValues = [];
  let result = text.replace(
    /(?:\+7|8)[\s(-]*800[\s)-]*100[\s-]*70[\s-]*10/g,
    (match) => {
      supportValues.push(match);
      return `@@SUPPORT_${supportValues.length - 1}@@`;
    },
  );

  const emergencyValues = [];
  result = result.replace(/\b(?:101|102|103|104|112)\b/g, (match) => {
    emergencyValues.push(match);
    return `@@EMERGENCY_${emergencyValues.length - 1}@@`;
  });

  result = result.replace(
    /(?:\+7|8)[\s(.-]*\d{3}[\s).-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}/g,
    '[телефон скрыт]',
  );

  result = result.replace(
    /@@SUPPORT_(\d+)@@/g,
    (_match, index) => supportValues[Number(index)] || '',
  );
  return result.replace(
    /@@EMERGENCY_(\d+)@@/g,
    (_match, index) => emergencyValues[Number(index)] || '',
  );
}

const DATA_REQUEST_RE =
  /(?:пришлите|отправьте|сообщите|назовите|продиктуйте)\s+(?:мне\s+)?(?:код|пароль|снилс|паспорт|номер карты|cvv|cvc)/iu;

export function sanitizeModelOutput(value, { maxLength = MAX_OUTPUT_LENGTH } = {}) {
  let text = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<[^>]*>/g, '')
    .trim();

  if (!text) {
    return FALLBACK_REPLY;
  }

  if (DATA_REQUEST_RE.test(text)) {
    return SAFE_DATA_REPLY;
  }

  if (text.includes('```')) {
    return REFUSAL_REPLIES.code;
  }

  text = sanitizeLinks(text);
  text = sanitizePhones(text);
  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  if (!text) {
    return FALLBACK_REPLY;
  }

  if (text.length > maxLength) {
    return `${text.slice(0, maxLength).trim()}…`;
  }

  return text;
}

export function isSearchAllowed(raw) {
  const text = normalizeText(raw);
  if (!text || text.length < 3) {
    return false;
  }
  if (detectTrollRequest(raw) || detectSecretRequest(raw)) {
    return false;
  }
  return includesAny(text, GOSU_CONTEXT) || includesAny(text, [
    'портал',
    'официальн',
    'войти',
    'вход',
    'кабинет',
    'парол',
    'логин',
    'аккаунт',
    'врач',
    'поликлиник',
    'прививк',
    'налог',
    'штраф',
    'пристав',
    'загран',
    'водительск',
    'недвижим',
    'кадастр',
    'регистрац',
    'материнск',
    'ребен',
    'ребён',
    'инвалид',
    'военкомат',
    'безработ',
    'самозанят',
    'жкх',
    'коммунал',
    'квартир',
    'полис',
    'омс',
  ]);
}

export { FALLBACK_REPLY, SAFE_DATA_REPLY, URGENT_GENERIC, URGENT_AFTER_CODE, URGENT_LINK };
