import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const PAGES = ['safety.html', 'account.html', 'calls.html', 'help.html', 'quiz.html'];
const NAV_LINKS = [
  'index.html',
  'safety.html',
  'account.html',
  'calls.html',
  'help.html',
  'quiz.html',
];

async function load(name) {
  return readFile(new URL(`../${name}`, import.meta.url), 'utf8');
}

test('пять новых страниц на месте и оформлены в едином стиле', async () => {
  for (const page of PAGES) {
    const html = await load(page);
    assert.match(html, /^<!doctype html>/i, page);
    assert.match(html, /<html lang="ru">/, page);
    assert.match(html, /<meta name="viewport"/, page);
    assert.match(html, /<meta name="description" content="[^"]{40,}"/, page);
    assert.match(html, /<title>[^<]+— Безопасный вопрос<\/title>/, page);
    assert.match(html, /<link rel="stylesheet" href="styles\.css">/, page);
    assert.match(html, /<script src="pages\.js" defer><\/script>/, page);
    assert.match(html, /id="fontToggle"/, page);
    assert.match(html, /class="skip-link" href="#content"/, page);
    assert.match(html, /<main id="content" class="guide-layout">/, page);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${page}: один h1`);
  }
});

test('навигация на всех страницах ведёт на шесть разделов и отмечает текущий', async () => {
  const allPages = ['index.html', ...PAGES];
  for (const page of allPages) {
    const html = await load(page);
    const nav = html.match(/<nav class="site-nav"[\s\S]*?<\/nav>/)?.[0] || '';
    assert.ok(nav, `${page}: есть навигация`);
    for (const href of NAV_LINKS) {
      assert.ok(nav.includes(`href="${href}"`), `${page}: ссылка на ${href}`);
    }
    const current = page === 'index.html' ? 'index.html' : page;
    assert.ok(
      nav.includes(`href="${current}" aria-current="page"`),
      `${page}: текущий раздел отмечен`,
    );
  }
});

test('страницы не упоминают старое название и не содержат сторонних ссылок', async () => {
  const userFacing = [...PAGES, 'quiz.js', 'pages.js'];
  for (const file of userFacing) {
    const text = await load(file);
    assert.ok(!/госуслуг/i.test(text), `${file}: нет старого названия`);
  }

  for (const page of PAGES) {
    const html = await load(page);
    const hrefs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    for (const href of hrefs) {
      if (/^https?:\/\//i.test(href)) {
        assert.match(
          href,
          /^https:\/\/(?:[a-z0-9-]+\.)?gosuslugi\.ru(?:\/|$)/i,
          `${page}: сторонняя ссылка ${href}`,
        );
      }
    }
    assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), `${page}: нет встроенных скриптов`);
    assert.ok(!/<style[\s>]/i.test(html), `${page}: нет встроенных стилей`);
    assert.ok(!/\son[a-z]+="/i.test(html), `${page}: нет inline-обработчиков`);
  }
});

test('на страницах есть телефон поддержки и экстренный номер', async () => {
  for (const page of PAGES) {
    const html = await load(page);
    assert.ok(html.includes('tel:88001007010'), `${page}: телефон поддержки`);
    assert.ok(html.includes('8 800 100 70 10'), `${page}: номер поддержки текстом`);
  }
  const calls = await load('calls.html');
  assert.ok(calls.includes('112'), 'calls.html: экстренный номер');
  const help = await load('help.html');
  assert.ok(help.includes('112'), 'help.html: экстренный номер');
});

test('мини-тест состоит из шести сбалансированных вопросов с объяснениями', async () => {
  const html = await load('quiz.html');
  const questions = html.match(/<section class="guide-step quiz-question"[\s\S]*?<\/section>/g) || [];
  assert.equal(questions.length, 6);

  const answers = { scammer: 0, real: 0 };
  for (const [index, question] of questions.entries()) {
    const answer = question.match(/data-answer="(scammer|real)"/)?.[1];
    assert.ok(answer, `вопрос ${index + 1}: задан ответ`);
    answers[answer] += 1;

    const choices = [...question.matchAll(/data-choice="(scammer|real)"/g)].map((m) => m[1]);
    assert.deepEqual(choices.sort(), ['real', 'scammer'], `вопрос ${index + 1}: два варианта`);

    const explanation = question.match(/class="quiz-explanation"[^>]*>([^<]+)</)?.[1]?.trim();
    assert.ok(explanation && explanation.length > 30, `вопрос ${index + 1}: объяснение`);
    assert.match(question, /class="quiz-feedback" aria-live="polite"/);
  }
  assert.equal(answers.scammer, 3);
  assert.equal(answers.real, 3);
  assert.match(html, /id="quizResult"[^>]*hidden/);
  assert.match(html, /id="quizReset"/);
});

test('скрипты страниц не используют хранилища, cookies и сеть', async () => {
  for (const file of ['quiz.js', 'pages.js']) {
    const code = await load(file);
    assert.ok(!/localStorage|sessionStorage|document\.cookie|indexedDB|fetch\(|XMLHttpRequest/i.test(code), file);
  }
  const quiz = await load('quiz.js');
  assert.match(quiz, /Правильных ответов/);
  assert.match(quiz, /data-choice/);
  assert.match(quiz, /quizReset/);

  const pages = await load('pages.js');
  assert.match(pages, /is-large-text/);
  assert.match(pages, /fontToggle/);
});

test('сервер отдаёт новые страницы и pages.js по белому списку', async () => {
  const server = await load('server.mjs');
  for (const route of [
    '/safety.html',
    '/account.html',
    '/calls.html',
    '/help.html',
    '/quiz.html',
    '/quiz.js',
    '/pages.js',
  ]) {
    assert.ok(server.includes(`'${route}'`), `маршрут ${route}`);
  }
});
