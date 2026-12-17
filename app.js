import {
  MICROCOPY,
  SUPPORT_PHONE,
  buildFinishSpeech,
  buildInfoSpeech,
  buildSafetySpeech,
  buildStepSpeech,
  classify,
  getInfo,
  getScenario,
  isOfficialUrl,
  normalizeText,
  CONTINUE_WORDS,
  REPEAT_WORDS,
  RESET_WORDS,
  STOP_WORDS,
  TOPIC_WORDS,
} from './assistant.js';
import {
  FALLBACK,
  OFFICIAL_URL,
  TOPICS,
  URGENT_AFTER_CODE,
  URGENT,
} from './knowledge.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const speechSupported =
  typeof window !== 'undefined' &&
  'speechSynthesis' in window &&
  'SpeechSynthesisUtterance' in window;
const Recognition =
  typeof window !== 'undefined'
    ? window.SpeechRecognition || window.webkitSpeechRecognition
    : null;
const prefersReducedMotion =
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

const state = {
  activeScenario: null,
  activeStep: null,
  speechEnabled: true,
  largeText: false,
  listening: false,
  recognition: null,
  ignoreRecognitionEnd: false,
  currentSpeech: null,
  toastTimer: null,
  agentSession: null,
  agentEpoch: 0,
};

const dom = {
  chatLog: document.getElementById('chatLog'),
  questionInput: document.getElementById('questionInput'),
  composeForm: document.getElementById('composeForm'),
  micButton: document.getElementById('micButton'),
  micLabel: document.getElementById('micLabel'),
  sendButton: document.getElementById('sendButton'),
  voiceToggle: document.getElementById('voiceToggle'),
  voiceToggleLabel: document.getElementById('voiceToggleLabel'),
  resetButton: document.getElementById('resetButton'),
  fontToggle: document.getElementById('fontToggle'),
  securityButton: document.getElementById('securityButton'),
  securityDialog: document.getElementById('securityDialog'),
  resetDialog: document.getElementById('resetDialog'),
  toast: document.getElementById('toast'),
};

const templates = {
  welcome: document.getElementById('tpl-welcome'),
  topic: document.getElementById('tpl-topic'),
  user: document.getElementById('tpl-user-message'),
  assistant: document.getElementById('tpl-assistant-message'),
  step: document.getElementById('tpl-step'),
  info: document.getElementById('tpl-info'),
  support: document.getElementById('tpl-support'),
  privacy: document.getElementById('tpl-privacy'),
  safety: document.getElementById('tpl-safety'),
  completion: document.getElementById('tpl-completion'),
  fallback: document.getElementById('tpl-fallback'),
  topics: document.getElementById('tpl-topics'),
  simple: document.getElementById('tpl-simple'),
  agent: document.getElementById('tpl-agent'),
};

function fromTemplate(template) {
  return template.content.firstElementChild.cloneNode(true);
}

function setIcon(useElement, name) {
  if (useElement) {
    useElement.setAttribute('href', `#icon-${name}`);
  }
}

function createIcon(name, className = 'icon') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

function scrollToBottom(focusElement = null) {
  requestAnimationFrame(() => {
    dom.chatLog.scrollTo({
      top: dom.chatLog.scrollHeight,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
    if (focusElement) {
      requestAnimationFrame(() => {
        focusElement.focus?.({ preventScroll: true });
      });
    }
  });
}

function scrollCardIntoView(card, focusElement = null) {
  if (!card) {
    return;
  }
  requestAnimationFrame(() => {
    const logRect = dom.chatLog.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    dom.chatLog.scrollTo({
      top: Math.max(0, dom.chatLog.scrollTop + cardRect.top - logRect.top - 4),
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
    if (focusElement) {
      requestAnimationFrame(() => {
        focusElement.focus?.({ preventScroll: true });
      });
    }
  });
}

function showToast(message, { danger = false, duration = 6000 } = {}) {
  if (!dom.toast) {
    return;
  }
  if (state.toastTimer) {
    window.clearTimeout(state.toastTimer);
  }
  dom.toast.textContent = message;
  dom.toast.classList.toggle('toast--danger', danger);
  dom.toast.setAttribute('role', danger ? 'alert' : 'status');
  dom.toast.hidden = false;
  state.toastTimer = window.setTimeout(() => {
    dom.toast.hidden = true;
    dom.toast.textContent = '';
  }, duration);
}

function openDialog(dialog) {
  if (!dialog) {
    return;
  }
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
}

function closeDialog(dialog) {
  if (!dialog) {
    return;
  }
  if (typeof dialog.close === 'function') {
    dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
}

function removeWelcome() {
  dom.chatLog.querySelector('.welcome')?.remove();
}

function createTopicButton(topic, index) {
  const button = fromTemplate(templates.topic);
  button.dataset.topicId = topic.id;
  button.classList.toggle('topic-card--danger', topic.tone === 'danger');
  setIcon(button.querySelector('.topic-icon use'), topic.icon || 'info');
  button.querySelector('.topic-text').textContent = topic.label;
  button.addEventListener('click', () => handleTopic(topic));
  return button;
}

function fillTopicGrid(grid) {
  if (!grid) {
    return;
  }
  grid.replaceChildren();
  TOPICS.forEach((topic, index) => {
    grid.append(createTopicButton(topic, index));
  });
}

function renderWelcome({ focus = false } = {}) {
  stopSpeaking();
  abortRecognition();
  state.activeScenario = null;
  state.activeStep = null;
  const welcome = fromTemplate(templates.welcome);
  fillTopicGrid(welcome.querySelector('.topic-grid'));
  dom.chatLog.replaceChildren(welcome);
  dom.chatLog.scrollTop = 0;
  if (focus) {
    requestAnimationFrame(() => {
      welcome.querySelector('h1')?.focus({ preventScroll: true });
    });
  }
}

function appendUserMessage(text) {
  const article = fromTemplate(templates.user);
  article.querySelector('.message-bubble').textContent = text;
  dom.chatLog.append(article);
  scrollToBottom();
}

function createAssistantMessage({ danger = false } = {}) {
  const article = fromTemplate(templates.assistant);
  if (danger) {
    article.classList.add('message--danger');
  }
  const bubble = article.querySelector('.message-bubble');
  dom.chatLog.append(article);
  return { article, bubble };
}

function bindListen(button, text) {
  if (!button) {
    return;
  }
  button.addEventListener('click', () => toggleSpeech(text, button));
}

function bindTopicsButton(button) {
  if (!button) {
    return;
  }
  button.addEventListener('click', () => {
    showTopicsMessage({ focus: true });
  });
}

function resetSpeakButton(button) {
  if (!button) {
    return;
  }
  const label = button.querySelector('span');
  if (label) {
    label.textContent = button.dataset.originalLabel || 'Прослушать';
  }
  button.setAttribute('aria-pressed', 'false');
  setIcon(button.querySelector('use'), 'speaker');
}

function getRussianVoice() {
  if (!speechSupported) {
    return null;
  }
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find(
      (voice) =>
        voice.lang?.toLowerCase().startsWith('ru') &&
        /female|irina|milena|google|yandex/i.test(voice.name),
    ) ||
    voices.find((voice) => voice.lang?.toLowerCase().startsWith('ru')) ||
    null
  );
}

function stopSpeaking() {
  if (!speechSupported) {
    return;
  }
  window.speechSynthesis.cancel();
  if (state.currentSpeech?.button) {
    resetSpeakButton(state.currentSpeech.button);
  }
  state.currentSpeech = null;
}

function resetSpeech(utterance) {
  if (state.currentSpeech?.utterance !== utterance) {
    return;
  }
  if (state.currentSpeech.button) {
    resetSpeakButton(state.currentSpeech.button);
  }
  state.currentSpeech = null;
}

function speak(text, button = null) {
  if (!speechSupported || !state.speechEnabled || !text) {
    return;
  }
  stopSpeaking();

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'ru-RU';
  utterance.rate = 0.9;
  utterance.pitch = 1;
  const voice = getRussianVoice();
  if (voice) {
    utterance.voice = voice;
  }

  if (button) {
    button.dataset.originalLabel =
      button.querySelector('span')?.textContent || 'Прослушать';
    button.setAttribute('aria-pressed', 'true');
    const label = button.querySelector('span');
    if (label) {
      label.textContent = 'Остановить';
    }
    setIcon(button.querySelector('use'), 'speaker-off');
  }

  state.currentSpeech = { utterance, button, text };
  utterance.onend = () => resetSpeech(utterance);
  utterance.onerror = () => resetSpeech(utterance);

  try {
    window.speechSynthesis.speak(utterance);
  } catch {
    resetSpeech(utterance);
    showToast(MICROCOPY.speechUnsupported, { danger: true });
  }
}

function toggleSpeech(text, button) {
  if (!speechSupported) {
    showToast(MICROCOPY.speechUnsupported, { danger: true });
    return;
  }
  if (state.currentSpeech?.button === button) {
    stopSpeaking();
    return;
  }
  if (!state.speechEnabled) {
    setSpeechEnabled(true, { silent: true });
  }
  speak(text, button);
}

function setSpeechEnabled(enabled, { silent = false } = {}) {
  state.speechEnabled = enabled;
  dom.voiceToggle.setAttribute('aria-pressed', String(enabled));
  dom.voiceToggleLabel.textContent = enabled ? 'Голос: вкл' : 'Голос: выкл';
  setIcon(dom.voiceToggle.querySelector('use'), enabled ? 'speaker' : 'speaker-off');
  if (!enabled) {
    stopSpeaking();
  }
  if (!silent) {
    showToast(
      enabled
        ? 'Озвучка включена. Я буду читать шаги вслух.'
        : 'Озвучка выключена.',
    );
  }
}

function resetMicUi() {
  state.listening = false;
  dom.micButton.classList.remove('is-listening');
  dom.micButton.setAttribute('aria-pressed', 'false');
  dom.micLabel.textContent = 'Сказать голосом';
  dom.questionInput.placeholder = MICROCOPY.inputPlaceholder;
}

function abortRecognition() {
  if (!state.recognition) {
    resetMicUi();
    return;
  }
  state.ignoreRecognitionEnd = true;
  try {
    state.recognition.abort();
  } catch {
    // The browser may already have stopped recognition.
  }
  state.recognition = null;
  resetMicUi();
}

function startListening() {
  if (!Recognition) {
    showToast(MICROCOPY.voiceUnsupported, { danger: true });
    return;
  }
  stopSpeaking();
  const recognition = new Recognition();
  state.recognition = recognition;
  state.ignoreRecognitionEnd = false;
  recognition.lang = 'ru-RU';
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  let finalText = '';

  recognition.onstart = () => {
    state.listening = true;
    dom.questionInput.value = '';
    dom.questionInput.placeholder = MICROCOPY.listening;
    dom.micButton.classList.add('is-listening');
    dom.micButton.setAttribute('aria-pressed', 'true');
    dom.micLabel.textContent = 'Слушаю…';
  };

  recognition.onresult = (event) => {
    let interim = '';
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      const transcript = result[0]?.transcript || '';
      if (result.isFinal) {
        finalText += `${transcript} `;
      } else {
        interim += transcript;
      }
    }
    dom.questionInput.value = `${finalText}${interim}`.trim();
  };

  recognition.onerror = (event) => {
    state.ignoreRecognitionEnd = true;
    const code = event.error;
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      showToast('Разрешите доступ к микрофону в настройках браузера.', {
        danger: true,
        duration: 9000,
      });
    } else if (code === 'no-speech') {
      showToast('Я не расслышал. Попробуйте ещё раз или напишите текстом.', {
        danger: true,
      });
    } else if (code === 'audio-capture') {
      showToast('Микрофон не найден. Проверьте, что он подключён.', {
        danger: true,
      });
    } else if (code === 'network') {
      showToast('Не удалось распознать голос. Напишите вопрос текстом.', {
        danger: true,
      });
    } else if (code !== 'aborted') {
      showToast('Не получилось включить микрофон. Напишите вопрос текстом.', {
        danger: true,
      });
    }
  };

  recognition.onend = () => {
    const text = dom.questionInput.value.trim();
    const hadError = state.ignoreRecognitionEnd;
    const shouldSubmit = !hadError && Boolean(text);
    state.recognition = null;
    state.ignoreRecognitionEnd = false;
    resetMicUi();
    if (shouldSubmit) {
      dom.questionInput.value = '';
      processInput(text, { fromVoice: true });
    } else if (!text && !hadError) {
      showToast('Я не расслышал. Попробуйте ещё раз или напишите текстом.');
    }
  };

  try {
    recognition.start();
  } catch {
    state.recognition = null;
    resetMicUi();
    showToast('Не получилось включить микрофон. Напишите вопрос текстом.', {
      danger: true,
    });
  }
}

function toggleListening() {
  if (!Recognition) {
    showToast(MICROCOPY.voiceUnsupported, { danger: true });
    return;
  }
  if (state.listening && state.recognition) {
    state.ignoreRecognitionEnd = false;
    state.recognition.stop();
    return;
  }
  startListening();
}

function finishStepActions(actionsElement, label) {
  if (!actionsElement) {
    return;
  }
  const nextButton = actionsElement.querySelector('.btn-next');
  if (!nextButton) {
    return;
  }
  const done = document.createElement('span');
  done.className = 'step-done';
  done.append(createIcon('check'), document.createTextNode(label));
  nextButton.replaceWith(done);
}

function deactivateActiveStep(label) {
  if (!state.activeStep) {
    return;
  }
  finishStepActions(state.activeStep.actionsElement, label);
  state.activeStep = null;
}

function appendSimpleMessage(text, { autoSpeak = true } = {}) {
  const { bubble } = createAssistantMessage();
  const card = fromTemplate(templates.simple);
  card.querySelector('.card-text').textContent = text;
  bindListen(card.querySelector('.btn-listen'), text);
  bubble.append(card);
  if (autoSpeak) {
    speak(text);
  }
  scrollToBottom();
}

function appendStep(scenario, index) {
  const step = scenario.steps[index];
  if (!step) {
    return;
  }

  const { bubble } = createAssistantMessage();
  const card = fromTemplate(templates.step);
  card.querySelector('.step-kicker').textContent = scenario.title;
  card.querySelector('.step-count').textContent = `Шаг ${index + 1} из ${scenario.steps.length}`;
  card.querySelector('.step-number').textContent = String(index + 1);
  card.querySelector('.step-text').textContent = step.text;

  const progress = card.querySelector('.progress-dots');
  progress.setAttribute('aria-valuemax', String(scenario.steps.length));
  progress.setAttribute('aria-valuenow', String(index + 1));
  progress.setAttribute(
    'aria-label',
    `Шаг ${index + 1} из ${scenario.steps.length}`,
  );
  for (let dotIndex = 0; dotIndex < scenario.steps.length; dotIndex += 1) {
    const dot = document.createElement('span');
    dot.className = 'progress-dot';
    if (dotIndex < index) {
      dot.classList.add('is-done');
    } else if (dotIndex === index) {
      dot.classList.add('is-current');
    }
    progress.append(dot);
  }

  const tip = card.querySelector('.step-tip');
  if (step.tip) {
    tip.hidden = false;
    tip.querySelector('p').textContent = step.tip;
  } else {
    tip.hidden = true;
  }

  const officialLink = card.querySelector('.official-link');
  officialLink.href = OFFICIAL_URL;
  if (step.link && isOfficialUrl(OFFICIAL_URL)) {
    officialLink.hidden = false;
  } else {
    officialLink.hidden = true;
  }

  const phone = card.querySelector('.phone-inline');
  phone.href = SUPPORT_PHONE.href;
  if (step.phone) {
    phone.hidden = false;
    phone.querySelector('span').textContent = SUPPORT_PHONE.display;
  } else {
    phone.hidden = true;
  }

  const stepSpeech = buildStepSpeech(scenario, index);
  const listenButton = card.querySelector('.btn-listen');
  bindListen(listenButton, stepSpeech);

  const nextButton = card.querySelector('.btn-next');
  const isLast = index >= scenario.steps.length - 1;
  if (isLast) {
    nextButton.querySelector('span').textContent = 'Готово';
  }
  nextButton.addEventListener('click', () => {
    if (
      !state.activeScenario ||
      state.activeScenario.id !== scenario.id ||
      state.activeScenario.index !== index
    ) {
      return;
    }
    advanceScenario();
  });

  bubble.append(card);
  state.activeStep = {
    scenarioId: scenario.id,
    index,
    actionsElement: card.querySelector('.step-actions'),
  };
  speak(stepSpeech);
  scrollCardIntoView(card, nextButton);
}

function advanceScenario() {
  if (!state.activeScenario) {
    return;
  }
  const scenario = getScenario(state.activeScenario.id);
  if (!scenario) {
    return;
  }
  const index = state.activeScenario.index;
  if (index >= scenario.steps.length - 1) {
    completeScenario(scenario);
    return;
  }
  if (state.activeStep?.index === index) {
    finishStepActions(state.activeStep.actionsElement, 'Шаг пройден');
  }
  state.activeScenario.index = index + 1;
  appendStep(scenario, index + 1);
}

function completeScenario(scenario) {
  if (!state.activeScenario || state.activeScenario.id !== scenario.id) {
    return;
  }
  deactivateActiveStep('Инструкция завершена');
  state.activeScenario = null;

  const { bubble } = createAssistantMessage();
  const card = fromTemplate(templates.completion);
  card.querySelector('.card-title').textContent = scenario.finish.title;
  card.querySelector('.card-text').textContent = scenario.finish.text;

  const phone = card.querySelector('.phone-inline');
  phone.href = SUPPORT_PHONE.href;
  if (scenario.finish.phone) {
    phone.hidden = false;
    phone.querySelector('span').textContent = SUPPORT_PHONE.display;
  } else {
    phone.hidden = true;
  }

  const finishSpeech = buildFinishSpeech(scenario);
  bindListen(card.querySelector('.btn-listen'), finishSpeech);
  bindTopicsButton(card.querySelector('.btn-topics'));
  bubble.append(card);
  speak(finishSpeech);
  scrollCardIntoView(card, card.querySelector('.btn-topics'));
}

function startScenario(scenario) {
  stopSpeaking();
  removeWelcome();
  deactivateActiveStep('Инструкция остановлена');
  state.activeScenario = { id: scenario.id, index: 0 };
  state.activeStep = null;
  appendStep(scenario, 0);
}

function handleTopic(topic) {
  if (topic.action === 'urgent') {
    removeWelcome();
    appendUserMessage(topic.label);
    showUrgent(URGENT);
    return;
  }
  const scenario = getScenario(topic.scenarioId);
  if (!scenario) {
    showToast('Эта тема пока недоступна.');
    return;
  }
  abortRecognition();
  stopSpeaking();
  removeWelcome();
  appendUserMessage(topic.userText || topic.label);
  startScenario(scenario);
}

function showTopicsMessage({ focus = false } = {}) {
  stopSpeaking();
  deactivateActiveStep('Инструкция остановлена');
  state.activeScenario = null;

  const { bubble } = createAssistantMessage();
  const card = fromTemplate(templates.topics);
  fillTopicGrid(card.querySelector('.topic-grid'));
  bubble.append(card);

  const speech = 'Выберите тему на экране или напишите свой вопрос.';
  speak(speech);
  scrollCardIntoView(card, focus ? card.querySelector('.topic-card') : null);
}

function showFallback() {
  const { bubble } = createAssistantMessage();
  const card = fromTemplate(templates.fallback);
  card.querySelector('.card-title').textContent = FALLBACK.title;
  card.querySelector('.card-text').textContent = FALLBACK.text;

  const speech = `${FALLBACK.title}. ${FALLBACK.text} Телефон поддержки: ${SUPPORT_PHONE.display}.`;
  bindListen(card.querySelector('.btn-listen'), speech);
  bindTopicsButton(card.querySelector('.btn-topics'));
  bubble.append(card);
  speak(speech);
  scrollCardIntoView(card, card.querySelector('.btn-topics'));
}

function findOfficialUrl(text) {
  const matches = String(text ?? '').match(/https?:\/\/[^\s<>"']+/giu) || [];
  for (const match of matches) {
    const candidate = match.replace(/[.,;:!?)]+$/u, '');
    if (isOfficialUrl(candidate)) {
      return candidate;
    }
  }
  return null;
}

function showAgentReply(text) {
  const { bubble } = createAssistantMessage();
  const card = fromTemplate(templates.agent);
  card.querySelector('.agent-text').textContent = text;

  const officialUrl = findOfficialUrl(text);
  const link = card.querySelector('.official-link');
  if (officialUrl) {
    link.href = officialUrl;
    link.hidden = false;
  } else {
    link.hidden = true;
  }

  bindListen(card.querySelector('.btn-listen'), text);
  bindTopicsButton(card.querySelector('.btn-topics'));
  bubble.append(card);
  speak(text);
  scrollCardIntoView(card, card.querySelector('.btn-topics'));
}

async function requestAgent(text) {
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (state.agentSession) {
      headers['X-Agent-Session'] = state.agentSession;
    }
    const response = await fetch('/api/agent', {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: text }),
    });
    if (!response.ok) {
      return null;
    }
    return await response.json();
  } catch {
    return null;
  }
}

function resetAgentSessionById(sessionId) {
  if (!sessionId) {
    return;
  }
  fetch('/api/agent/reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
    keepalive: true,
  }).catch(() => {});
}

function resetAgentSession() {
  const sessionId = state.agentSession;
  state.agentSession = null;
  resetAgentSessionById(sessionId);
}

async function showFallbackOrAgent(text) {
  const epoch = state.agentEpoch;
  const pending = createAssistantMessage();
  const pendingCard = fromTemplate(templates.simple);
  pendingCard.querySelector('.card-text').textContent = 'Секунду, ищу ответ…';
  pendingCard.querySelector('.btn-listen')?.remove();
  pending.bubble.append(pendingCard);
  scrollToBottom();

  const data = await requestAgent(text);
  if (epoch !== state.agentEpoch) {
    pending.article.remove();
    // Если пользователь успел нажать «Заново», не оставляем новую сессию на сервере.
    if (data?.sessionId && data.sessionId !== state.agentSession) {
      resetAgentSessionById(data.sessionId);
    }
    return;
  }
  pending.article.remove();

  if (data?.sessionId) {
    state.agentSession = data.sessionId;
  }

  const canShow =
    data &&
    ['ok', 'refused', 'urgent', 'not_configured', 'error'].includes(data.status) &&
    typeof data.reply === 'string' &&
    data.reply.trim();
  if (canShow) {
    showAgentReply(data.reply);
    return;
  }
  showFallback();
}

function showInfo(infoId) {
  const info = getInfo(infoId);
  if (!info) {
    showFallback();
    return;
  }

  const speech = buildInfoSpeech(info);

  if (infoId === 'support') {
    const { bubble } = createAssistantMessage();
    const card = fromTemplate(templates.support);
    card.querySelector('.card-title').textContent = info.title;
    card.querySelector('.card-text').textContent = info.text;

    const phone = card.querySelector('.phone-link');
    phone.href = SUPPORT_PHONE.href;
    phone.querySelector('span').textContent = SUPPORT_PHONE.display;

    bindListen(card.querySelector('.btn-listen'), speech);
    bindTopicsButton(card.querySelector('.btn-topics'));
    bubble.append(card);
    speak(speech);
    scrollCardIntoView(card, phone);
    return;
  }

  const { bubble } = createAssistantMessage();
  const card = fromTemplate(templates.info);
  card.querySelector('.card-title').textContent = info.title;
  card.querySelector('.card-text').textContent = info.text;

  const link = card.querySelector('.official-link');
  link.href = OFFICIAL_URL;
  if (info.link && isOfficialUrl(OFFICIAL_URL)) {
    link.hidden = false;
  } else {
    link.hidden = true;
  }

  const phone = card.querySelector('.phone-inline');
  phone.href = SUPPORT_PHONE.href;
  if (info.phone) {
    phone.hidden = false;
    phone.querySelector('span').textContent = SUPPORT_PHONE.display;
  } else {
    phone.hidden = true;
  }

  bindListen(card.querySelector('.btn-listen'), speech);
  bindTopicsButton(card.querySelector('.btn-topics'));
  bubble.append(card);
  speak(speech);
  scrollCardIntoView(card, card.querySelector('.btn-topics'));
}

function showPrivacy() {
  const { bubble } = createAssistantMessage();
  const card = fromTemplate(templates.privacy);
  const speech =
    'Я скрыл личные данные. Никогда не отправляйте коды из СМС, пароли, СНИЛС, паспорт и номер карты. Настоящая поддержка их не просит.';

  bindListen(card.querySelector('.btn-listen'), speech);
  bindTopicsButton(card.querySelector('.btn-topics'));
  bubble.append(card);
  speak(speech);
  scrollCardIntoView(card, card.querySelector('.btn-topics'));
}

function showSafety(safety, { redacted = false } = {}) {
  const { bubble } = createAssistantMessage({ danger: true });
  const card = fromTemplate(templates.safety);

  card.querySelector('.safety-kicker').textContent = safety.kicker;
  card.querySelector('.safety-title').textContent = safety.title;
  card.querySelector('.safety-lead').textContent = safety.lead;

  const steps = card.querySelector('.safety-steps');
  for (const step of safety.steps) {
    const item = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = step.title;
    item.append(title, document.createTextNode(` ${step.text}`));
    steps.append(item);
  }

  const note = card.querySelector('.safety-note');
  if (safety.note) {
    note.textContent = safety.note;
  } else {
    note.hidden = true;
  }

  card.querySelector('.safety-redacted').hidden = !redacted;

  const afterButton = card.querySelector('.btn-after-code');
  if (safety.afterCode) {
    afterButton.hidden = false;
    afterButton.addEventListener(
      'click',
      () => {
        afterButton.disabled = true;
        showSafety(URGENT_AFTER_CODE);
      },
      { once: true },
    );
  } else {
    afterButton.hidden = true;
  }

  const okButton = card.querySelector('.btn-safety-ok');
  okButton.addEventListener(
    'click',
    () => {
      okButton.disabled = true;
      showToast('Хорошо. Берегите себя.');
      showTopicsMessage({ focus: true });
    },
    { once: true },
  );

  const title = card.querySelector('.safety-title');
  title.setAttribute('tabindex', '-1');
  bubble.append(card);
  speak(buildSafetySpeech(safety));
  scrollCardIntoView(card, title);
}

function showUrgent(safety = URGENT, { redacted = false } = {}) {
  stopSpeaking();
  abortRecognition();
  removeWelcome();
  deactivateActiveStep('Инструкция остановлена');
  state.activeScenario = null;
  showSafety(safety, { redacted });
}

function repeatCurrentStep() {
  if (!state.activeScenario) {
    appendSimpleMessage(MICROCOPY.noRepeat);
    return;
  }
  const scenario = getScenario(state.activeScenario.id);
  const index = state.activeScenario.index;
  const text = buildStepSpeech(scenario, index);
  if (!text) {
    return;
  }
  if (!speechSupported) {
    showToast(MICROCOPY.speechUnsupported, { danger: true });
    return;
  }
  if (!state.speechEnabled) {
    setSpeechEnabled(true, { silent: true });
  }
  showToast(MICROCOPY.repeated);
  speak(text);
  state.activeStep?.actionsElement
    ?.closest('.message')
    ?.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'center',
    });
}

function includesCommand(normalizedText, words) {
  return words.some((word) => {
    const command = normalizeText(word);
    return (
      normalizedText === command ||
      normalizedText.startsWith(`${command} `) ||
      normalizedText.endsWith(` ${command}`)
    );
  });
}

function processInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) {
    dom.questionInput.focus();
    showToast('Напишите вопрос или нажмите «Сказать голосом».');
    return;
  }

  state.agentEpoch += 1;

  if (state.listening) {
    abortRecognition();
  }
  stopSpeaking();
  dom.questionInput.value = '';

  const normalized = normalizeText(text);

  if (includesCommand(normalized, RESET_WORDS)) {
    resetChat({ focus: true });
    return;
  }

  if (
    !normalized.includes('мошенник') &&
    includesCommand(normalized, STOP_WORDS)
  ) {
    showToast(MICROCOPY.stopped);
    return;
  }

  if (
    !state.activeScenario &&
    (includesCommand(normalized, CONTINUE_WORDS) ||
      includesCommand(normalized, REPEAT_WORDS))
  ) {
    removeWelcome();
    appendUserMessage(text);
    appendSimpleMessage(MICROCOPY.noScenario, { autoSpeak: false });
    showTopicsMessage();
    return;
  }

  if (
    state.activeScenario &&
    includesCommand(normalized, REPEAT_WORDS)
  ) {
    repeatCurrentStep();
    return;
  }

  if (
    state.activeScenario &&
    includesCommand(normalized, CONTINUE_WORDS)
  ) {
    removeWelcome();
    appendUserMessage(text);
    advanceScenario();
    return;
  }

  if (includesCommand(normalized, TOPIC_WORDS)) {
    removeWelcome();
    appendUserMessage(text);
    showTopicsMessage({ focus: true });
    return;
  }

  if (state.activeScenario && normalized === 'назад') {
    removeWelcome();
    appendUserMessage(text);
    appendSimpleMessage(MICROCOPY.backUnavailable);
    return;
  }

  const result = classify(text);
  const displayText = result.sensitive?.found
    ? result.sensitive.redacted
    : text;

  removeWelcome();
  appendUserMessage(displayText);

  const keepScenario =
    result.kind === 'thanks' ||
    result.kind === 'goodbye' ||
    result.kind === 'greeting';
  if (!keepScenario) {
    deactivateActiveStep('Инструкция остановлена');
    state.activeScenario = null;
  }

  switch (result.kind) {
    case 'scenario': {
      const scenario = getScenario(result.scenarioId);
      if (scenario) {
        startScenario(scenario);
      } else {
        showFallback();
      }
      break;
    }
    case 'info':
      showInfo(result.infoId);
      break;
    case 'urgent':
      showUrgent(result.safety, {
        redacted: Boolean(result.sensitive?.found),
      });
      break;
    case 'after-code':
      showUrgent(result.safety, {
        redacted: Boolean(result.sensitive?.found),
      });
      break;
    case 'privacy':
      showPrivacy();
      break;
    case 'fallback':
      showFallbackOrAgent(displayText);
      break;
    case 'thanks':
      appendSimpleMessage(MICROCOPY.thanks);
      break;
    case 'goodbye':
      appendSimpleMessage(MICROCOPY.goodbye);
      break;
    case 'greeting':
      appendSimpleMessage(MICROCOPY.greeting, { autoSpeak: false });
      if (!state.activeScenario) {
        showTopicsMessage();
      }
      break;
    case 'topics':
      showTopicsMessage({ focus: true });
      break;
    default:
      showFallback();
  }
}

function resetChat({ focus = true } = {}) {
  stopSpeaking();
  abortRecognition();
  state.agentEpoch += 1;
  resetAgentSession();
  state.activeScenario = null;
  state.activeStep = null;
  dom.questionInput.value = '';
  resetMicUi();
  renderWelcome({ focus });
  showToast('История стёрта. Начнём заново.');
}

function toggleFontSize() {
  state.largeText = !state.largeText;
  document.documentElement.classList.toggle('is-large-text', state.largeText);
  dom.fontToggle.setAttribute('aria-pressed', String(state.largeText));
  const label = dom.fontToggle.querySelector('.header-button-label');
  if (label) {
    label.textContent = state.largeText ? 'Обычный' : 'Крупнее';
  }
  const srLabel = dom.fontToggle.querySelector('.sr-only');
  if (srLabel) {
    srLabel.textContent = state.largeText
      ? 'Вернуть обычный шрифт'
      : 'Увеличить шрифт';
  }
  const icon = dom.fontToggle.querySelector('.font-icon');
  if (icon) {
    icon.textContent = state.largeText ? 'А−' : 'А+';
  }
  showToast(
    state.largeText ? 'Шрифт увеличен.' : 'Обычный размер шрифта.',
  );
}

function bindEvents() {
  dom.composeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.listening) {
      abortRecognition();
    }
    processInput(dom.questionInput.value);
  });

  dom.questionInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      dom.composeForm.requestSubmit();
    }
  });

  dom.micButton.addEventListener('click', toggleListening);

  dom.voiceToggle.addEventListener('click', () => {
    if (!speechSupported) {
      showToast(MICROCOPY.speechUnsupported, { danger: true });
      return;
    }
    setSpeechEnabled(!state.speechEnabled);
  });

  dom.fontToggle.addEventListener('click', toggleFontSize);
  dom.resetButton.addEventListener('click', () => openDialog(dom.resetDialog));
  dom.securityButton.addEventListener('click', () => openDialog(dom.securityDialog));

  document.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => closeDialog(button.closest('dialog')));
  });

  for (const dialog of [dom.securityDialog, dom.resetDialog]) {
    dialog?.addEventListener('click', (event) => {
      if (event.target === dialog) {
        closeDialog(dialog);
      }
    });
  }

  document.getElementById('confirmResetButton')?.addEventListener('click', () => {
    closeDialog(dom.resetDialog);
    resetChat({ focus: true });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopSpeaking();
      abortRecognition();
    }
  });

  window.addEventListener('pagehide', (event) => {
    stopSpeaking();
    abortRecognition();
    // При уходе со страницы или закрытии вкладки стираем серверную сессию.
    // При возврате из bfcache (persisted) историю сохраняем.
    if (!event.persisted) {
      resetAgentSession();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.currentSpeech) {
      stopSpeaking();
    }
  });
}

function init() {
  renderWelcome();
  bindEvents();

  if (!speechSupported) {
    state.speechEnabled = false;
    dom.voiceToggle.disabled = true;
    dom.voiceToggle.setAttribute('aria-pressed', 'false');
    dom.voiceToggleLabel.textContent = 'Голос недоступен';
    setIcon(dom.voiceToggle.querySelector('use'), 'speaker-off');
  } else {
    setSpeechEnabled(true, { silent: true });
  }

  if (!Recognition) {
    dom.micButton.title = MICROCOPY.voiceUnsupported;
  }
}

init();
