(() => {
  const questions = Array.from(document.querySelectorAll('.quiz-question'));
  const progress = document.getElementById('quizProgress');
  const result = document.getElementById('quizResult');
  const resultTitle = document.getElementById('quizResultTitle');
  const resultText = document.getElementById('quizResultText');
  const resetButton = document.getElementById('quizReset');
  if (!questions.length) return;

  const labels = { scammer: 'мошенник', real: 'настоящий сотрудник' };
  const answered = new Set();
  let correctCount = 0;

  const updateProgress = () => {
    if (progress) {
      progress.textContent = `Отвечено: ${answered.size} из ${questions.length}`;
    }
  };

  const showResult = () => {
    if (!result || answered.size !== questions.length) return;
    const total = questions.length;
    result.hidden = false;
    if (resultTitle) {
      resultTitle.textContent = `Правильных ответов: ${correctCount} из ${total}`;
    }
    if (resultText) {
      if (correctCount === total) {
        resultText.textContent = 'Отлично! Вы уверенно отличаете мошенника от настоящего сотрудника.';
      } else if (correctCount >= total - 2) {
        resultText.textContent = 'Хорошо! Один-два признака стоит повторить — перечитайте памятки и попробуйте ещё раз.';
      } else {
        resultText.textContent = 'Не расстраивайтесь. Прочитайте памятки «Признаки обмана» и «Подозрительный звонок», а потом пройдите тест снова.';
      }
    }
  };

  questions.forEach((question) => {
    const feedback = question.querySelector('.quiz-feedback');
    const explanation = question.querySelector('.quiz-explanation');
    const buttons = Array.from(question.querySelectorAll('[data-choice]'));
    const answer = question.dataset.answer;

    buttons.forEach((button) => {
      button.addEventListener('click', () => {
        if (answered.has(question)) return;
        answered.add(question);

        const choice = button.dataset.choice;
        const correct = choice === answer;
        if (correct) correctCount += 1;

        question.classList.add('is-answered');
        buttons.forEach((other) => {
          other.disabled = true;
          if (other.dataset.choice === answer) {
            other.classList.add('is-correct');
          }
        });
        if (!correct) {
          button.classList.add('is-wrong');
        }

        if (feedback) {
          feedback.textContent = correct
            ? 'Верно!'
            : `Не совсем. Правильный ответ: ${labels[answer] || 'смотрите объяснение'}.`;
          feedback.classList.add(correct ? 'is-correct' : 'is-wrong');
          feedback.focus({ preventScroll: true });
        }
        if (explanation) {
          explanation.hidden = false;
        }
        updateProgress();
        showResult();
      });
    });
  });

  if (resetButton) {
    resetButton.addEventListener('click', () => {
      answered.clear();
      correctCount = 0;
      questions.forEach((question) => {
        question.classList.remove('is-answered');
        question.querySelectorAll('[data-choice]').forEach((button) => {
          button.disabled = false;
          button.classList.remove('is-correct', 'is-wrong');
        });
        const feedback = question.querySelector('.quiz-feedback');
        if (feedback) {
          feedback.textContent = '';
          feedback.classList.remove('is-correct', 'is-wrong');
        }
        const explanation = question.querySelector('.quiz-explanation');
        if (explanation) {
          explanation.hidden = true;
        }
      });
      if (result) {
        result.hidden = true;
      }
      updateProgress();
      questions[0].scrollIntoView({ block: 'start' });
      const firstButton = questions[0].querySelector('[data-choice]');
      if (firstButton) {
        firstButton.focus({ preventScroll: true });
      }
    });
  }

  updateProgress();
})();
