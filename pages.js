(() => {
  const root = document.documentElement;
  const toggle = document.getElementById('fontToggle');
  if (!toggle) return;

  const apply = (large) => {
    root.classList.toggle('is-large-text', large);
    toggle.setAttribute('aria-pressed', String(large));

    const label = toggle.querySelector('.header-button-label');
    if (label) {
      label.textContent = large ? 'Обычный' : 'Крупнее';
    }

    const srLabel = toggle.querySelector('.sr-only');
    if (srLabel) {
      srLabel.textContent = large ? 'Вернуть обычный шрифт' : 'Увеличить шрифт';
    }

    const icon = toggle.querySelector('.font-icon');
    if (icon) {
      icon.textContent = large ? 'А−' : 'А+';
    }
  };

  toggle.addEventListener('click', () => {
    apply(!root.classList.contains('is-large-text'));
  });
})();
