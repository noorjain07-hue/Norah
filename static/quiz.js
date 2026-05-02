(() => {
  const views = {
    setup: document.getElementById("setup-view"),
    loading: document.getElementById("loading-view"),
    quiz: document.getElementById("quiz-view"),
    result: document.getElementById("result-view"),
  };

  const generateBtn = document.getElementById("generate-btn");
  const errorMsg = document.getElementById("error-msg");
  const vocabInput = document.getElementById("vocab");
  const totalCountEl = document.getElementById("total-count");

  const progressText = document.getElementById("progress-text");
  const progressFill = document.getElementById("progress-fill");
  const qTypeBadge = document.getElementById("q-type-badge");
  const qText = document.getElementById("q-text");
  const qOptions = document.getElementById("q-options");
  const qFeedback = document.getElementById("q-feedback");
  const qVerdict = document.getElementById("q-verdict");
  const qExplanation = document.getElementById("q-explanation");
  const submitBtn = document.getElementById("submit-btn");
  const nextBtn = document.getElementById("next-btn");

  const finalScore = document.getElementById("final-score");
  const finalPercent = document.getElementById("final-percent");
  const scoreMessage = document.getElementById("score-message");
  const reviewBtn = document.getElementById("review-btn");
  const retryBtn = document.getElementById("retry-btn");
  const reviewSection = document.getElementById("review-section");
  const reviewList = document.getElementById("review-list");

  const state = {
    questions: [],
    current: 0,
    selectedIndex: null,
    score: 0,
    answers: [],
  };

  // ---- View management ----
  function showView(name) {
    Object.values(views).forEach((v) => v.classList.remove("active"));
    views[name].classList.add("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ---- Setup view ----
  function getSelections() {
    const selections = {};
    document.querySelectorAll('input[data-type]').forEach((input) => {
      const v = parseInt(input.value, 10);
      if (!isNaN(v) && v > 0) {
        selections[input.dataset.type] = v;
      }
    });
    return selections;
  }

  function updateTotal() {
    let total = 0;
    document.querySelectorAll('input[data-type]').forEach((input) => {
      const v = parseInt(input.value, 10);
      if (!isNaN(v) && v > 0) total += v;
    });
    totalCountEl.textContent = total;
  }

  document.querySelectorAll('input[data-type]').forEach((input) => {
    input.addEventListener("input", updateTotal);
  });

  document.querySelectorAll('button.step').forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = document.getElementById(`count-${btn.dataset.target}`);
      let v = parseInt(target.value, 10) || 0;
      v = btn.dataset.action === "inc" ? v + 1 : Math.max(0, v - 1);
      target.value = v;
      updateTotal();
    });
  });

  function showError(msg) {
    errorMsg.textContent = msg;
    errorMsg.hidden = false;
  }

  function clearError() {
    errorMsg.hidden = true;
    errorMsg.textContent = "";
  }

  generateBtn.addEventListener("click", async () => {
    clearError();
    const vocab = vocabInput.value.trim();
    if (!vocab) {
      showError("Please paste some vocabulary or text first.");
      return;
    }
    const selections = getSelections();
    if (Object.keys(selections).length === 0) {
      showError("Pick at least one question type with a count above zero.");
      return;
    }

    showView("loading");
    try {
      const res = await fetch("/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vocab, selections }),
      });
      const data = await res.json();
      if (!res.ok) {
        showError(data.error || "Could not generate the quiz.");
        showView("setup");
        return;
      }
      if (!data.questions || data.questions.length === 0) {
        showError("No questions returned. Try again.");
        showView("setup");
        return;
      }
      startQuiz(data.questions);
    } catch (e) {
      showError(`Network error: ${e.message}`);
      showView("setup");
    }
  });

  // ---- Quiz logic ----
  function startQuiz(questions) {
    state.questions = questions;
    state.current = 0;
    state.score = 0;
    state.answers = [];
    showView("quiz");
    renderQuestion();
  }

  function renderQuestion() {
    const q = state.questions[state.current];
    state.selectedIndex = null;

    progressText.textContent = `Question ${state.current + 1} of ${state.questions.length}`;
    progressFill.style.width = `${((state.current) / state.questions.length) * 100}%`;

    qTypeBadge.textContent = q.type_label || q.type;
    qText.textContent = q.question;

    qOptions.innerHTML = "";
    q.options.forEach((opt, idx) => {
      const btn = document.createElement("button");
      btn.className = "option";
      btn.dataset.index = idx;
      btn.innerHTML = `<span class="option-letter">${String.fromCharCode(65 + idx)}</span><span>${escapeHTML(opt)}</span>`;
      btn.addEventListener("click", () => selectOption(idx));
      qOptions.appendChild(btn);
    });

    qFeedback.hidden = true;
    submitBtn.disabled = true;
    submitBtn.hidden = false;
    nextBtn.hidden = true;
  }

  function selectOption(idx) {
    state.selectedIndex = idx;
    document.querySelectorAll(".option").forEach((el, i) => {
      el.classList.toggle("selected", i === idx);
    });
    submitBtn.disabled = false;
  }

  submitBtn.addEventListener("click", () => {
    if (state.selectedIndex === null) return;
    const q = state.questions[state.current];
    const correct = state.selectedIndex === q.correct_index;
    if (correct) state.score++;
    state.answers.push({ chosen: state.selectedIndex, correct });

    document.querySelectorAll(".option").forEach((el, i) => {
      el.disabled = true;
      el.classList.remove("selected");
      if (i === q.correct_index) el.classList.add("correct");
      else if (i === state.selectedIndex) el.classList.add("incorrect");
    });

    qVerdict.textContent = correct ? "Correct" : "Incorrect";
    qVerdict.className = `verdict ${correct ? "correct" : "incorrect"}`;
    qExplanation.textContent = q.explanation;
    qFeedback.hidden = false;

    submitBtn.hidden = true;
    nextBtn.hidden = false;
    nextBtn.textContent = state.current === state.questions.length - 1 ? "Finish" : "Next Question";
  });

  nextBtn.addEventListener("click", () => {
    state.current++;
    if (state.current >= state.questions.length) {
      showResult();
    } else {
      renderQuestion();
    }
  });

  // ---- Result ----
  function showResult() {
    progressFill.style.width = "100%";
    const total = state.questions.length;
    const pct = Math.round((state.score / total) * 100);
    finalScore.textContent = `${state.score} / ${total}`;
    finalPercent.textContent = `${pct}%`;
    scoreMessage.textContent = scoreMessageFor(pct);
    reviewSection.hidden = true;
    reviewList.innerHTML = "";
    showView("result");
  }

  function scoreMessageFor(pct) {
    if (pct >= 90) return "Excellent. You're sharp on this set.";
    if (pct >= 75) return "Strong showing. Keep grinding.";
    if (pct >= 60) return "Decent. A few more rounds and you'll lock these in.";
    if (pct >= 40) return "Some gaps to close. Review the explanations carefully.";
    return "Tough round. Walk through the review and try again.";
  }

  reviewBtn.addEventListener("click", () => {
    if (!reviewSection.hidden) {
      reviewSection.hidden = true;
      reviewBtn.textContent = "Review Answers";
      return;
    }
    reviewList.innerHTML = "";
    state.questions.forEach((q, i) => {
      const ans = state.answers[i];
      const item = document.createElement("div");
      item.className = "review-item";
      const yourAnswer = q.options[ans.chosen];
      const correctAnswer = q.options[q.correct_index];
      const verdictClass = ans.correct ? "correct" : "incorrect";
      const verdictWord = ans.correct ? "✓" : "✗";
      item.innerHTML = `
        <span class="badge">${escapeHTML(q.type_label || q.type)}</span>
        <p class="review-q"><strong>Q${i + 1}.</strong> ${escapeHTML(q.question)}</p>
        <p class="review-line ${verdictClass}">${verdictWord} <strong>Your answer:</strong> ${escapeHTML(yourAnswer)}</p>
        ${ans.correct ? "" : `<p class="review-line correct"><strong>Correct:</strong> ${escapeHTML(correctAnswer)}</p>`}
        <p class="review-explanation">${escapeHTML(q.explanation)}</p>
      `;
      reviewList.appendChild(item);
    });
    reviewSection.hidden = false;
    reviewBtn.textContent = "Hide Review";
  });

  retryBtn.addEventListener("click", () => {
    showView("setup");
    clearError();
  });

  // ---- Helpers ----
  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
})();
