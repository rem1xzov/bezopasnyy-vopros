import {
  FALLBACK,
  INFO,
  MICROCOPY,
  SCENARIOS,
  SUPPORT_PHONE,
  URGENT,
  URGENT_AFTER_CODE,
  URGENT_LINK,
} from './knowledge.js';

const SCENARIO_RULES = {
  doctor: [
    ['врач', 3],
    ['поликлиник', 3],
    ['талон', 2],
    ['здоров', 2],
    ['медицин', 2],
    ['запис', 1],
  ],
  login: [
    ['войти', 3],
    ['вход', 2],
    ['парол', 3],
    ['логин', 2],
    ['аккаунт', 2],
    ['кабинет', 2],
    ['зайти', 2],
    ['восстановить', 1],
    ['снилс', 1],
  ],
  pension: [
    ['пенси', 3],
    ['выплат', 2],
    ['пособи', 2],
    ['льгот', 2],
  ],
  certificate: [
    ['справк', 3],
    ['выписк', 2],
    ['документ', 1],
    ['архив', 1],
  ],
  fraud: [
    ['мошенник', 3],
    ['обман', 2],
    ['фишинг', 3],
    ['защит', 1],
    ['безопасн', 1],
    ['развод', 2],
    ['аферист', 3],
  ],
};

const SUPPORT_CONTEXT = [
  'поддержк',
  'оператор',
  'живой человек',
  'нужен человек',
  'контакт центр',
  'контактный центр',
  'телефон портала',
  'телефон поддержки',
  'позвонить в поддержку',
  'телефон госуслуг',
  'позвонить в госуслуги',
];

const ASKING_WORDS = [
  'просят',
  'просили',
  'требуют',
  'спрашивают',
  'велят',
  'велели',
  'заставляют',
  'уговаривают',
];

const SHARING_WORDS = [
  'сказать',
  'сказали',
  'скажите',
  'назвать',
  'назовите',
  'сообщить',
  'сообщите',
  'продиктовать',
  'продиктуйте',
  'дать',
];

const ALREADY_SHARED_WORDS = [
  'назвал',
  'назвала',
  'сообщил',
  'сообщила',
  'продиктовал',
  'продиктовала',
  'отправил',
  'отправила',
  'сказал',
  'сказала',
];

const SUPPORT_NUMBER_RE = /8[\s-]*800[\s-]*100[\s-]*70[\s-]*10/g;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const LONG_NUMBER_RE = /\d(?:[\s-]*\d){9,}/;
const LONG_NUMBER_GLOBAL_RE = /\d(?:[\s-]*\d){9,}/g;
const FOUR_DIGITS_RE = /\d(?:[\s-]*\d){3,}/;
const FOUR_DIGITS_GLOBAL_RE = /\d(?:[\s-]*\d){3,}/g;
const SECRET_CONTEXT_RE =
  /(?:^|[^\p{L}])(?:код(?:а|у|ом|е|ы|ов)?|парол[ьи]?|пин|pin|cvv|cvc)(?:[^\p{L}]|$)/iu;
const DOC_CONTEXT_RE = /(?:снилс|паспорт|карт[аы]|счет|счёт)/iu;
const PASSWORD_VALUE_RE =
  /(?:парол[ьи]?|пин|pin)\s*[:=—-]?\s*([A-Za-zА-Яа-яЁё0-9!@#$%^&*_-]{4,})/iu;

export function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function includesAny(text, words) {
  return words.some((word) => text.includes(word));
}

function isShortCommand(text) {
  return text.split(/\s+/).filter(Boolean).length <= 4;
}

export function detectSensitive(raw) {
  const original = String(raw ?? '').trim();
  const supportValues = [];
  const protectedText = original.replace(SUPPORT_NUMBER_RE, (match) => {
    supportValues.push(match);
    return `@@SUPPORT_${supportValues.length - 1}@@`;
  });

  const kinds = new Set();

  if (EMAIL_RE.test(protectedText)) {
    kinds.add('email');
  }

  if (LONG_NUMBER_RE.test(protectedText)) {
    kinds.add('number');
  }

  const hasFourDigits = FOUR_DIGITS_RE.test(protectedText);
  if (SECRET_CONTEXT_RE.test(protectedText) && hasFourDigits) {
    kinds.add('code');
  }
  if (DOC_CONTEXT_RE.test(protectedText) && hasFourDigits) {
    kinds.add('document');
  }

  const passwordMatch = protectedText.match(PASSWORD_VALUE_RE);
  const hasPasswordSeparator = /[:=—-]/.test(passwordMatch?.[0] || '');
  if (
    passwordMatch &&
    (hasPasswordSeparator ||
      !/^(?:госуслуг|госуслуги|портал|портала|официальн|забыл|забыла|восстанов|смен|ввест|вход|сайт|от|на|в|не|как|где|куда)/iu.test(
        passwordMatch[1],
      ))
  ) {
    kinds.add('password');
  }

  const found = kinds.size > 0;
  let redacted = protectedText;

  if (found) {
    if (passwordMatch) {
      redacted = redacted.replace(passwordMatch[0], '[пароль скрыт]');
    }
    redacted = redacted
      .replace(EMAIL_RE, '[почта скрыта]')
      .replace(LONG_NUMBER_GLOBAL_RE, '[номер скрыт]')
      .replace(FOUR_DIGITS_GLOBAL_RE, '[цифры скрыты]');
  }

  redacted = redacted.replace(
    /@@SUPPORT_(\d+)@@/g,
    (_match, index) => supportValues[Number(index)] || '',
  );

  return {
    found,
    kinds: [...kinds],
    redacted: redacted.trim() || original,
  };
}

export function detectUrgent(raw) {
  const text = normalizeText(raw);
  if (!text) {
    return null;
  }

  const deniedSharing = new RegExp(
    `не\\s+(?:${ALREADY_SHARED_WORDS.join('|')})`,
    'u',
  ).test(text);
  const sharedCode =
    (text.includes('код') || text.includes('парол') || text.includes('пин')) &&
    ALREADY_SHARED_WORDS.some((word) => text.includes(word)) &&
    !deniedSharing;
  const sharedCodeThirdPerson =
    /(?:код|парол).{0,20}уже/.test(text) &&
    /(?:назвали|сообщили|продиктовали|отправили)/.test(text);

  if (sharedCode || sharedCodeThirdPerson) {
    return { kind: 'after-code' };
  }

  const rawText = String(raw ?? '');
  const urls = rawText.match(/(?:https?:\/\/|www\.)[^\s<>"']+/giu) || [];
  const messageSource = includesAny(text, [
    'смс',
    'sms',
    'мессенджер',
    'ватсап',
    'whatsapp',
    'телеграм',
    'telegram',
  ]);
  const hasSuspiciousUrl = urls.some((url) => {
    const candidate = url.toLowerCase().startsWith('www.')
      ? `https://${url}`
      : url;
    if (isOfficialUrl(candidate)) {
      return false;
    }
    try {
      const host = new URL(candidate).hostname.toLowerCase();
      return host.includes('gosuslugi') || messageSource;
    } catch {
      return messageSource;
    }
  });
  if (hasSuspiciousUrl) {
    return { kind: 'urgent', variant: 'link' };
  }

  const secretMentioned =
    text.includes('код') ||
    text.includes('парол') ||
    text.includes('пин') ||
    text.includes('cvv') ||
    text.includes('cvc');
  const personalMentioned = includesAny(text, [
    'снилс',
    'паспорт',
    'номер карты',
    'данные карты',
  ]);
  const asking = includesAny(text, ASKING_WORDS);
  const toldToShare =
    includesAny(text, SHARING_WORDS) &&
    (text.includes('мне') || text.includes('говорят') || text.includes('велят'));

  if ((secretMentioned || personalMentioned) && (asking || toldToShare)) {
    return { kind: 'urgent' };
  }

  if (text.includes('безопасный счет')) {
    return { kind: 'urgent' };
  }

  const incomingCall =
    text.includes('мне звонят') ||
    text.includes('мне позвонили') ||
    text.includes('мне звонит') ||
    text.includes('мне позвонил') ||
    text.includes('звонят из') ||
    text.includes('позвонили из') ||
    text.includes('звонит из') ||
    text.includes('позвонил из') ||
    text.includes('звонок из');

  if (
    incomingCall &&
    includesAny(text, [
      'банк',
      'госуслуг',
      'портал',
      'поддержк',
      'полиц',
      'следовател',
      'фсб',
      'служба безопасности',
      'мошенник',
    ])
  ) {
    return { kind: 'urgent' };
  }

  if (
    (text.includes('звонят') || text.includes('позвонили')) &&
    text.includes('мошенник')
  ) {
    return { kind: 'urgent' };
  }

  if (
    includesAny(text, ['представились', 'представился', 'назвались', 'назвался']) &&
    includesAny(text, ['банк', 'госуслуг', 'портал', 'полиц', 'фсб', 'поддержк'])
  ) {
    return { kind: 'urgent' };
  }

  const transferContext = includesAny(text, [
    'перевести',
    'перевод',
    'перевел',
    'перевела',
    'отправить',
    'отправил',
    'отправила',
  ]);
  const moneyContext = includesAny(text, ['деньги', 'средства', 'рубли']);
  const suspiciousTransfer =
    transferContext &&
    moneyContext &&
    (includesAny(text, ['безопасн', 'незнаком', 'мошенник', 'сказали', 'велят', 'велели']) ||
      (asking && includesAny(text, ['счет', 'карт'])));
  if (suspiciousTransfer) {
    return { kind: 'urgent' };
  }
  if (asking && (moneyContext || text.includes('перевести') || text.includes('перевод'))) {
    return { kind: 'urgent' };
  }

  if (/(?:взломали|взломан|хакеры|хакер)/u.test(text)) {
    return { kind: 'urgent' };
  }

  if (
    includesAny(text, [
      'удаленный доступ',
      'удаленном доступе',
      'anydesk',
      'teamviewer',
      'тимвивер',
      'энидеск',
      'rustdesk',
    ])
  ) {
    return { kind: 'urgent' };
  }

  if (
    (text.includes('ссылка') ||
      text.includes('ссылку') ||
      text.includes('ссылке') ||
      text.includes('ссылкой')) &&
    includesAny(text, [
      'смс',
      'sms',
      'мессенджер',
      'ватсап',
      'whatsapp',
      'телеграм',
      'telegram',
    ])
  ) {
    return { kind: 'urgent', variant: 'link' };
  }

  if (
    /(?:обманули|обманул|развели|кинули|украли деньги|списали деньги|пропали деньги)/u.test(
      text,
    )
  ) {
    return { kind: 'urgent' };
  }

  if (/(?:угрожают|шантажируют|требуют деньги)/u.test(text)) {
    return { kind: 'urgent' };
  }

  if (text.includes('курьер') && includesAny(text, ['деньги', 'наличные', 'передать'])) {
    return { kind: 'urgent' };
  }

  if (
    (text.includes('перевел') || text.includes('перевела')) &&
    includesAny(text, ['мошенник', 'незнаком'])
  ) {
    return { kind: 'urgent' };
  }

  if (text.includes('стоп') && text.includes('мошенник')) {
    return { kind: 'urgent' };
  }

  return null;
}

export function matchScenario(rawOrNormalized) {
  const text = normalizeText(rawOrNormalized);
  if (!text) {
    return null;
  }

  let best = null;
  for (const [id, rules] of Object.entries(SCENARIO_RULES)) {
    let score = 0;
    for (const [stem, weight] of rules) {
      if (text.includes(stem)) {
        score += weight;
      }
    }
    if (score >= 2 && (!best || score > best.score)) {
      best = { id, score };
    }
  }

  return best?.id || null;
}

export function classify(raw) {
  const original = String(raw ?? '').trim();
  const text = normalizeText(original);

  if (!text) {
    return { kind: 'empty' };
  }

  const sensitive = detectSensitive(original);
  const urgent = detectUrgent(original);

  if (urgent) {
    const safety =
      urgent.kind === 'after-code'
        ? URGENT_AFTER_CODE
        : urgent.variant === 'link'
          ? URGENT_LINK
          : URGENT;
    return {
      kind: urgent.kind,
      variant: urgent.variant,
      normalized: text,
      sensitive,
      safety,
    };
  }

  if (sensitive.found) {
    return {
      kind: 'privacy',
      normalized: text,
      sensitive,
    };
  }

  if (
    includesAny(text, SUPPORT_CONTEXT) ||
    (text.includes('позвон') &&
      (text.includes('госуслуг') || text.includes('портал')))
  ) {
    return { kind: 'info', infoId: 'support', normalized: text };
  }

  if (includesAny(text, ['смс', 'sms']) && text.includes('код')) {
    return { kind: 'info', infoId: 'sms', normalized: text };
  }

  const officialSiteQuestion =
    (text.includes('официальн') || text.includes('поддельн')) &&
    (text.includes('сайт') || text.includes('ссылк') || text.includes('адрес'));
  if (
    officialSiteQuestion ||
    text.includes('проверить сайт') ||
    text.includes('адрес сайта')
  ) {
    return { kind: 'info', infoId: 'official', normalized: text };
  }

  const scenarioId = matchScenario(text);
  if (scenarioId) {
    return { kind: 'scenario', scenarioId, normalized: text };
  }

  const callContext =
    /(?:мне|нам)\s+(?:звон|позвон)/u.test(text) ||
    /(?:звонят|позвонили)/u.test(text) ||
    text.includes('незнакомый номер');
  if (callContext && !text.includes('позвонить в')) {
    return { kind: 'info', infoId: 'call', normalized: text };
  }

  if (
    /что такое (?:официальный )?портал|зачем нужен (?:официальный )?портал|расскажи.*(?:официальн[а-яё]* портал|госуслуг)|что можно.*(?:официальн[а-яё]* портал|госуслуг)/u.test(
      text,
    )
  ) {
    return { kind: 'info', infoId: 'about', normalized: text };
  }

  if (
    /^(?:привет|здравствуйте|здравствуй|добрый день|добрый вечер|доброе утро|хай)(?:\s|$)/u.test(
      text,
    )
  ) {
    return { kind: 'greeting', normalized: text };
  }

  if (/(?:спасибо|благодарю|спс)/u.test(text)) {
    return { kind: 'thanks', normalized: text };
  }

  if (/(?:до свидания|всего доброго|пока)(?:\s|$)/u.test(text) && isShortCommand(text)) {
    return { kind: 'goodbye', normalized: text };
  }

  if (
    /^(?:темы|меню|покажи темы|другая тема|выбери тему)(?:\s|$)/u.test(text) ||
    text.includes('выбрать тему')
  ) {
    return { kind: 'topics', normalized: text };
  }

  return { kind: 'fallback', normalized: text, fallback: FALLBACK };
}

export function getScenario(id) {
  return SCENARIOS[id] || null;
}

export function getInfo(id) {
  return INFO[id] || null;
}

export function isOfficialUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'gosuslugi.ru' || url.hostname.endsWith('.gosuslugi.ru'))
    );
  } catch {
    return false;
  }
}

export function buildStepSpeech(scenario, index) {
  const step = scenario?.steps?.[index];
  if (!step) {
    return '';
  }
  const tip = step.tip ? ` ${step.tip}` : '';
  return `Шаг ${index + 1} из ${scenario.steps.length}. ${step.text}${tip}`;
}

export function buildFinishSpeech(scenario) {
  if (!scenario?.finish) {
    return '';
  }
  return `${scenario.finish.title}. ${scenario.finish.text}`;
}

export function buildSafetySpeech(safety) {
  if (!safety) {
    return '';
  }
  const steps = (safety.steps || [])
    .map((step) => `${step.title} ${step.text}`)
    .join(' ');
  return [safety.title, safety.lead, steps, safety.note].filter(Boolean).join(' ');
}

export function buildInfoSpeech(info) {
  if (!info) {
    return '';
  }
  const phone = info.phone ? ` Телефон: ${SUPPORT_PHONE.display}.` : '';
  return `${info.title}. ${info.text}${phone}`;
}

export const CONTINUE_WORDS = [
  'дальше',
  'следующий',
  'следующий шаг',
  'продолжить',
  'продолжай',
  'готово',
  'закончить',
  'ок',
  'ok',
  'да',
];

export const REPEAT_WORDS = [
  'повтори',
  'повторите',
  'еще раз',
  'ещё раз',
  'не понял',
  'не поняла',
  'не расслышал',
  'не расслышала',
];

export const STOP_WORDS = ['стоп', 'останови', 'остановись', 'хватит', 'тише'];

export const RESET_WORDS = ['заново', 'сначала', 'начать сначала', 'новый чат'];

export const TOPIC_WORDS = ['темы', 'меню', 'другая тема', 'другие темы', 'выбрать тему'];

export { MICROCOPY, SUPPORT_PHONE };
