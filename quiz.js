document.querySelectorAll('.quiz-question').forEach((question) => {
  question.querySelectorAll('[data-choice]').forEach((button) => {
    button.addEventListener('click', () => {
      const correct = button.dataset.choice === question.dataset.answer;
      question.querySelector('.quiz-feedback').textContent = correct ? 'Верно!' : 'Не совсем. Посмотрите объяснение:';
      question.querySelector('.quiz-explanation').hidden = false;
    });
  });
});
