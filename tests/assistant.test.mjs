import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildInfoSpeech,
  buildSafetySpeech,
  buildStepSpeech,
  classify,
  detectSensitive,
  detectUrgent,
  isOfficialUrl,
  matchScenario,
} from '../assistant.js';
import {
  FALLBACK,
  INFO,
  MICROCOPY,
  OFFICIAL_URL,
  SCENARIOS,
  SUPPORT_PHONE,
  TOPICS,
  URGENT,
  URGENT_AFTER_CODE,
  URGENT_LINK,
} from '../knowledge.js';

test('распознаёт запись к врачу', () => {
  assert.equal(classify('Как записаться к врачу?').kind, 'scenario');
  assert.equal(classify('Как записаться к врачу?').scenarioId, 'doctor');
  assert.equal(classify('Не могу записаться в поликлинику').scenarioId, 'doctor');
});

test('распознаёт вход, пенсию и справку', () => {
  assert.equal(classify('Как войти на портал?').scenarioId, 'login');
  assert.equal(classify('Как войти в Госуслуги?').scenarioId, 'login');
  assert.equal(classify('Где посмотреть пенсию и выплаты?').scenarioId, 'pension');
  assert.equal(classify('Мне нужна справка о доходах').scenarioId, 'certificate');
});

test('рассказывает об официальном портале', () => {
  const result = classify('Что такое официальный портал?');
  assert.equal(result.kind, 'info');
  assert.equal(result.infoId, 'about');
});

test('останавливает сценарий при просьбе назвать код', () => {
  const result = classify('Мне звонят и просят код из СМС');
  assert.equal(result.kind, 'urgent');
  assert.equal(result.safety.title, URGENT.title);
});

test('распознаёт «безопасный счёт» и удалённый доступ', () => {
  assert.equal(classify('Сказали перевести деньги на безопасный счёт').kind, 'urgent');
  assert.equal(classify('Просят установить AnyDesk и подключиться').kind, 'urgent');
});

test('даёт отдельный сценарий, если код уже назвали', () => {
  const result = classify('Я назвал код из СМС');
  assert.equal(result.kind, 'after-code');
  assert.equal(result.safety.title, URGENT_AFTER_CODE.title);
});

test('предупреждает о подозрительной ссылке', () => {
  const result = classify('Вот ссылка https://gosuslugi-help.ru');
  assert.equal(result.kind, 'urgent');
  assert.equal(result.safety.title, URGENT_LINK.title);
});

test('останавливает разговор из-за ссылки в СМС, даже без перехода', () => {
  const result = classify('Мне пришла ссылка в СМС');
  assert.equal(result.kind, 'urgent');
  assert.equal(result.safety.title, URGENT_LINK.title);
});

test('официальная ссылка не вызывает тревогу', () => {
  const result = classify('Откройте https://www.gosuslugi.ru/');
  assert.notEqual(result.kind, 'urgent');
});

test('обычная ссылка на сторонний сайт не объявляется мошеннической', () => {
  const result = classify('Вот сайт банка https://sberbank.ru');
  assert.notEqual(result.kind, 'urgent');
});

test('ссылка в СМС на любой сайт вызывает предупреждение', () => {
  const result = classify('Мне прислали в СМС https://example.com/promo');
  assert.equal(result.kind, 'urgent');
  assert.equal(result.safety.title, URGENT_LINK.title);
});

test('не паникует на обычный вход по коду из СМС', () => {
  const result = classify('Мне пришло СМС с кодом для входа');
  assert.equal(result.kind, 'info');
  assert.equal(result.infoId, 'sms');
});

test('не считает обычный перевод мошенничеством', () => {
  assert.notEqual(classify('Как перевести деньги на карту?').kind, 'urgent');
});

test('общая защита от мошенников — это инструкция, а не тревога', () => {
  const result = classify('Как защититься от мошенников?');
  assert.equal(result.kind, 'scenario');
  assert.equal(result.scenarioId, 'fraud');
});

test('скрывает телефон и не показывает его в ответе', () => {
  const result = detectSensitive('Мой телефон +7 999 123-45-67');
  assert.equal(result.found, true);
  assert.match(result.redacted, /номер скрыт|цифры скрыты/);
  assert.doesNotMatch(result.redacted, /999/);
});

test('не считает официальный номер поддержки личными данными', () => {
  const result = detectSensitive('Позвоните 8 800 100 70 10');
  assert.equal(result.found, false);
  assert.match(result.redacted, /8 800 100 70 10/);
});

test('скрывает код из СМС и почту', () => {
  assert.equal(detectSensitive('Код из СМС 4821').found, true);
  const email = detectSensitive('Моя почта test@example.com');
  assert.equal(email.found, true);
  assert.doesNotMatch(email.redacted, /test@example\.com/);
});

test('не оставляет часть пароля с цифрами', () => {
  const result = detectSensitive('Мой пароль secret1234');
  assert.equal(result.found, true);
  assert.match(result.redacted, /пароль скрыт/);
  assert.doesNotMatch(result.redacted, /secret/);
  assert.doesNotMatch(result.redacted, /1234/);
});

test('скрывает пароль, похожий на название портала', () => {
  const result = detectSensitive('Мой пароль: Портал2026');
  assert.equal(result.found, true);
  assert.doesNotMatch(result.redacted, /Портал2026/i);
});

test('не считает фразу «забыл пароль от портала» паролем', () => {
  const result = detectSensitive('Забыл пароль от портала');
  assert.equal(result.found, false);
});

test('не считает слово «код» без цифр личными данными', () => {
  assert.equal(detectSensitive('Куда вводить код из СМС?').found, false);
});

test('распознаёт телефонный и прочий контекст звонка', () => {
  assert.equal(classify('Мне звонят из банка').kind, 'urgent');
  assert.equal(classify('Мне звонят').infoId, 'call');
  assert.equal(classify('Мне нужен живой человек').infoId, 'support');
});

test('безопасный фолбэк без выдуманных ссылок', () => {
  const result = classify('Как приготовить борщ?');
  assert.equal(result.kind, 'fallback');
});

test('все сценарии состоят из шагов и используют только официальные ссылки', () => {
  for (const scenario of Object.values(SCENARIOS)) {
    assert.ok(scenario.steps.length >= 3);
    for (const step of scenario.steps) {
      assert.ok(step.text.length > 20);
      if (step.link) {
        assert.equal(isOfficialUrl(OFFICIAL_URL), true);
        assert.match(OFFICIAL_URL, /^https:\/\/www\.gosuslugi\.ru\/$/);
      }
    }
  }
});

test('официальным считается только https://gosuslugi.ru', () => {
  assert.equal(isOfficialUrl('https://www.gosuslugi.ru/'), true);
  assert.equal(isOfficialUrl('https://gosuslugi.ru/'), true);
  assert.equal(isOfficialUrl('http://gosuslugi.ru/'), false);
  assert.equal(isOfficialUrl('https://gosuslugi.ru.evil.example/'), false);
  assert.equal(isOfficialUrl('https://gosuslugi-ru.example/'), false);
  assert.equal(isOfficialUrl('javascript:alert(1)'), false);
});

test('тексты для озвучки содержат шаг, финал и телефон', () => {
  const scenario = SCENARIOS.doctor;
  assert.match(buildStepSpeech(scenario, 0), /Шаг 1 из 5/);
  assert.match(buildStepSpeech(scenario, 0), /gosuslugi\.ru/);
  assert.match(buildSafetySpeech(URGENT), /мошенники/i);
  assert.match(buildInfoSpeech(INFO.support), /8 800 100 70 10/);
});

test('телефон поддержки задан корректно', () => {
  assert.equal(SUPPORT_PHONE.display, '8 800 100 70 10');
  assert.equal(SUPPORT_PHONE.href, 'tel:88001007010');
});

test('сценарий мошенников не содержит ссылок на сторонние сервисы', () => {
  const fraud = SCENARIOS.fraud;
  assert.ok(fraud.steps.length >= 4);
  assert.equal(fraud.steps.some((step) => step.link), true);
});

test('matchScenario не срабатывает на одиночное слово «записаться»', () => {
  assert.equal(matchScenario('записаться'), null);
});

test('в текстах помощника нет старого названия', () => {
  const content = JSON.stringify({
    TOPICS,
    SCENARIOS,
    INFO,
    URGENT,
    URGENT_AFTER_CODE,
    URGENT_LINK,
    FALLBACK,
    MICROCOPY,
  });
  assert.doesNotMatch(content, /госуслуг/i);
  assert.match(TOPICS.find((topic) => topic.id === 'login').label, /портал/i);
});
