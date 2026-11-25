"use strict";

const $ = (id) => document.getElementById(id);
const ratings = ["again", "hard", "good", "easy"];
const canSpeak =
  "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
const state = {
  learner: "pessoal",
  data: null,
  queue: [],
  index: 0,
  screen: "dashboard",
  revealed: false,
  preview: null,
  pending: null,
  saving: false,
  starting: false,
  mode: canSpeak ? "listen" : "read",
  token: 0,
  dashboardToken: 0,
};
try {
  state.learner = localStorage.getItem("mnemo.learner") || "pessoal";
} catch {
  /* Storage is optional. */
}

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { method = "GET", body, key } = {}) {
  let response;
  try {
    response = await fetch(
      `/web-api/learners/${encodeURIComponent(state.learner)}${path}`,
      {
        method,
        headers: {
          "X-Mnemo-Client": "web",
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15000),
      },
    );
  } catch {
    throw new RequestError(
      "Não foi possível conectar. Confira sua conexão e tente novamente.",
      0,
    );
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new RequestError(
      "O servidor não respondeu como esperado. Tente novamente.",
      response.status,
    );
  }
  if (!response.ok) {
    const messages = {
      403: "Abra o Mnemo neste computador usando localhost ou 127.0.0.1.",
      404: "Essa frase não está mais disponível neste perfil.",
      409: "O progresso desta frase mudou em outra sessão. Vamos atualizar sua fila.",
      422: "Confira os campos preenchidos e tente novamente.",
    };
    throw new RequestError(
      messages[response.status] ||
        "Não foi possível concluir. Tente novamente em instantes.",
      response.status,
    );
  }
  return data;
}

function notice(id, message) {
  $(id).textContent = message || "";
  $(id).hidden = !message;
}
let toastTimer;
function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => {
    $("toast").hidden = true;
  }, 4500);
}

function show(screen) {
  state.screen = screen;
  for (const name of ["dashboard", "study", "completion"])
    $(name).hidden = screen !== name;
  if (screen !== "study") {
    document.body.classList.remove("focus");
    $("focus-button").querySelector("span").textContent = "Entrar no modo foco";
    if (canSpeak) speechSynthesis.cancel();
    state.token++;
  }
  $("profile-button").disabled = screen === "study";
  window.scrollTo({ top: 0, behavior: "instant" });
}

function updateProfile() {
  const label = state.learner === "pessoal" ? "Pessoal" : state.learner;
  $("profile-label").textContent =
    label.length > 22 ? `${label.slice(0, 20)}…` : label;
  $("profile-button").title = `Perfil: ${label}. Trocar perfil de estudo`;
  $("avatar").textContent = label.charAt(0).toLocaleUpperCase("pt-BR");
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function phraseContent(phrase) {
  const content = phrase.item.content;
  return {
    question:
      typeof content.question === "string"
        ? content.question
        : "Conteúdo sem pergunta",
    answer:
      typeof content.answer === "string"
        ? content.answer
        : "Este item não tem uma resposta em texto.",
    language: typeof content.language === "string" ? content.language : "en-US",
  };
}

function renderLibrary(items) {
  const fragment = document.createDocumentFragment();
  for (const phrase of items) {
    const content = phraseContent(phrase);
    const row = element("article", "phrase-row");
    const text = element("div", "phrase-text");
    text.append(
      element("p", "phrase-question", content.question),
      element("p", "phrase-answer", content.answer),
    );
    const isNew = phrase.enrollment.memory === null;
    const due = new Date(phrase.enrollment.next_review_at) <= new Date();
    let status = "Agendada";
    if (isNew) status = "Nova";
    else if (due) status = "Revisar";
    const badge = element(
      "span",
      `phrase-state${isNew ? " new" : due ? " due" : ""}`,
      status,
    );
    badge.title = `Próxima revisão: ${new Date(phrase.enrollment.next_review_at).toLocaleString("pt-BR")}`;
    row.append(text, badge);
    fragment.append(row);
  }
  $("phrase-list").replaceChildren(fragment);
}

async function loadDashboard({ quiet = false } = {}) {
  if (!quiet) show("dashboard");
  updateProfile();
  const token = ++state.dashboardToken;
  const learner = state.learner;
  $("stats").setAttribute("aria-busy", "true");
  $("start-button").disabled = true;
  notice("dashboard-error", "");
  try {
    const data = await request("/dashboard");
    if (
      learner !== state.learner ||
      token !== state.dashboardToken ||
      state.screen !== "dashboard"
    )
      return;
    state.data = data;
    $("pending-count").textContent = data.pending;
    $("phrase-count").textContent = data.phrases;
    $("word-count").textContent = data.unique_words;
    $("library-count").textContent = data.phrases;
    $("pending-note").textContent = data.pending
      ? "Prontas para você revisar"
      : "Tudo em dia por aqui";
    $("start-button").disabled = !data.pending;
    $("start-button").firstChild.textContent = data.pending
      ? "Revisar agora "
      : "Tudo em dia ";
    $("empty-state").hidden = data.phrases > 0;
    $("library-loading").hidden = true;
    $("next-review").textContent =
      data.next_review_at && !data.pending
        ? `Próxima revisão: ${new Date(data.next_review_at).toLocaleString("pt-BR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
        : "";
    renderLibrary(data.items);
  } catch (error) {
    if (
      learner === state.learner &&
      token === state.dashboardToken &&
      state.screen === "dashboard"
    ) {
      notice(
        "dashboard-error",
        `${error.message} Recarregue a página para tentar de novo.`,
      );
      $("library-loading").hidden = true;
    }
  } finally {
    if (learner === state.learner && token === state.dashboardToken)
      $("stats").setAttribute("aria-busy", "false");
  }
}

function intervalLabel(seconds) {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86400) {
    const hours = Math.round(seconds / 3600);
    return `${hours} ${hours === 1 ? "hora" : "horas"}`;
  }
  const days = Math.round(seconds / 86400);
  return `${days} ${days === 1 ? "dia" : "dias"}`;
}

function renderPrompt() {
  const phrase = state.queue[state.index];
  if (!phrase) return;
  const content = phraseContent(phrase);
  $("question").textContent = content.question;
  $("question").hidden = !state.revealed && state.mode === "listen";
  $("question-mask").hidden = state.revealed || state.mode === "read";
  $("question-mask").replaceChildren(
    ...content.question
      .split(/\s+/)
      .slice(0, 7)
      .map((word) =>
        element(
          "span",
          `mask-word${word.length <= 3 ? " short" : word.length > 7 ? " long" : ""}`,
        ),
      ),
  );
  $("answer").textContent = content.answer;
  $("answer").hidden = !state.revealed;
  $("recall-hint").hidden = state.revealed;
  $("recall-hint").textContent =
    state.mode === "listen"
      ? "Ouça a frase e tente lembrar o significado."
      : "Leia a frase e tente lembrar o significado.";
  $("reveal-button").hidden = state.revealed;
  $("ratings").hidden = !state.revealed;
  $("listen-mode").classList.toggle("active", state.mode === "listen");
  $("listen-mode").setAttribute("aria-pressed", state.mode === "listen");
  $("read-mode").classList.toggle("active", state.mode === "read");
  $("read-mode").setAttribute("aria-pressed", state.mode === "read");
  $("audio-button").disabled = !canSpeak;
  $("audio-button").title = canSpeak
    ? "Ouvir frase (R)"
    : "Seu navegador não oferece leitura em voz alta";
}

function renderRatings() {
  for (const button of document.querySelectorAll("[data-rating]")) {
    const rating = button.dataset.rating;
    const choice = state.preview?.choices.find(
      (option) => option.rating === rating,
    );
    button.disabled =
      state.saving ||
      !choice ||
      Boolean(state.pending && state.pending.rating !== rating);
    button.classList.toggle(
      "pending",
      Boolean(state.pending && state.pending.rating === rating),
    );
    button.querySelector("small").textContent =
      state.pending?.rating === rating
        ? state.saving
          ? "Salvando…"
          : "Tentar novamente"
        : choice
          ? intervalLabel(choice.interval_seconds)
          : "Carregando…";
  }
}

async function loadCard() {
  if (canSpeak) speechSynthesis.cancel();
  if (state.index >= state.queue.length) {
    show("completion");
    $("completion-message").textContent =
      `${state.index} ${state.index === 1 ? "frase revisada" : "frases revisadas"}. Seus próximos intervalos já estão preparados.`;
    $("finish-button").focus();
    return;
  }
  const token = ++state.token;
  state.revealed = false;
  state.preview = null;
  state.pending = null;
  notice("study-error", "");
  $("retry-preview").hidden = true;
  $("audio-button").classList.remove("speaking");
  const remaining = state.queue.slice(state.index);
  const newCount = remaining.filter((p) => p.enrollment.memory === null).length;
  const learning = remaining.filter(
    (p) => p.enrollment.memory !== null && p.last_rating === "again",
  ).length;
  const review = remaining.length - newCount - learning;
  $("queue-breakdown").replaceChildren(
    element("span", "", "("),
    element("span", "new", newCount),
    element("span", "", " + "),
    element("span", "learning", learning),
    element("span", "", " + "),
    element("span", "review", review),
    element("span", "", ")"),
  );
  $("queue-breakdown").setAttribute(
    "aria-label",
    `${newCount} novas, ${learning} reaprendendo, ${review} revisões`,
  );
  $("review-position").textContent =
    `Revisão ${state.index + 1} de ${state.queue.length}`;
  $("progress-fill").max = state.queue.length;
  $("progress-fill").value = state.index;
  renderPrompt();
  renderRatings();
  $("reveal-button").focus();
  try {
    const id = state.queue[state.index].enrollment.id;
    const preview = await request(`/enrollments/${id}/preview`, {
      method: "POST",
    });
    if (token !== state.token || state.screen !== "study") return;
    state.preview = preview;
    renderRatings();
  } catch (error) {
    if (token !== state.token) return;
    notice("study-error", error.message);
    $("retry-preview").hidden = false;
  }
}

async function startStudy() {
  if (state.starting) return;
  state.starting = true;
  $("profile-button").disabled = true;
  $("start-button").disabled = true;
  notice("dashboard-error", "");
  try {
    const queue = await request("/queue");
    if (!queue.length) {
      await loadDashboard();
      toast("Tudo em dia. Volte quando sua próxima revisão chegar.");
      return;
    }
    state.queue = queue;
    state.index = 0;
    show("study");
    await loadCard();
  } catch (error) {
    notice("dashboard-error", error.message);
    $("start-button").disabled = false;
  } finally {
    state.starting = false;
    $("profile-button").disabled = state.screen === "study";
  }
}

function reveal() {
  if (state.screen !== "study" || state.revealed) return;
  state.revealed = true;
  renderPrompt();
  renderRatings();
  const good = document.querySelector('[data-rating="good"]');
  if (!good.disabled) good.focus();
}

async function submitRating(rating) {
  if (
    !state.revealed ||
    !state.preview ||
    state.saving ||
    (state.pending && state.pending.rating !== rating)
  )
    return;
  const id = state.queue[state.index].enrollment.id;
  if (!state.pending)
    state.pending = {
      rating,
      key: crypto.randomUUID(),
      version: state.preview.version,
    };
  const attempt = state.pending;
  state.saving = true;
  renderRatings();
  notice("study-error", "");
  $("back-button").disabled = true;
  try {
    await request(`/enrollments/${id}/reviews`, {
      method: "POST",
      key: attempt.key,
      body: { rating: attempt.rating, expected_version: attempt.version },
    });
    state.index++;
    state.pending = null;
    state.saving = false;
    await loadCard();
  } catch (error) {
    if (error.status === 409 || error.status === 404) {
      state.pending = null;
      await loadDashboard();
      toast(error.message);
    } else {
      notice(
        "study-error",
        `${error.message} Clique na mesma avaliação para tentar novamente.`,
      );
    }
  } finally {
    state.saving = false;
    $("back-button").disabled = false;
    renderRatings();
  }
}

function speak() {
  if (!canSpeak || state.screen !== "study") return;
  speechSynthesis.cancel();
  const content = phraseContent(state.queue[state.index]);
  const utterance = new SpeechSynthesisUtterance(content.question);
  utterance.lang = content.language;
  utterance.rate = 0.9;
  const voice = speechSynthesis
    .getVoices()
    .find(
      (voice) => voice.lang.toLowerCase() === content.language.toLowerCase(),
    );
  if (voice) utterance.voice = voice;
  utterance.onstart = () => $("audio-button").classList.add("speaking");
  utterance.onend = () => $("audio-button").classList.remove("speaking");
  utterance.onerror = (event) => {
    $("audio-button").classList.remove("speaking");
    if (event.error !== "canceled" && event.error !== "interrupted") {
      state.mode = "read";
      renderPrompt();
      toast(
        "Áudio indisponível neste navegador. Você pode continuar no modo leitura.",
      );
    }
  };
  speechSynthesis.speak(utterance);
}

function openPhraseDialog() {
  notice("form-error", "");
  $("phrase-dialog").showModal();
}
$("add-button").addEventListener("click", openPhraseDialog);
$("empty-add-button").addEventListener("click", openPhraseDialog);
for (const button of document.querySelectorAll("[data-close]"))
  button.addEventListener("click", () => $(button.dataset.close).close());
for (const dialog of document.querySelectorAll("dialog"))
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      const box = dialog.getBoundingClientRect();
      if (
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      )
        dialog.close();
    }
  });
$("phrase-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("save-phrase").disabled) return;
  const values = new FormData(event.currentTarget);
  const question = values.get("question").trim();
  const answer = values.get("answer").trim();
  if (!question || !answer) {
    notice("form-error", "Preencha a frase e a tradução.");
    return;
  }
  $("save-phrase").disabled = true;
  notice("form-error", "");
  try {
    await request("/phrases", {
      method: "POST",
      body: { question, answer, language: values.get("language") },
    });
    $("phrase-dialog").close();
    $("phrase-form").reset();
    await loadDashboard();
    toast("Frase adicionada. Uma nova lembrança começa aqui.");
  } catch (error) {
    notice("form-error", error.message);
  } finally {
    $("save-phrase").disabled = false;
  }
});
$("examples-button").addEventListener("click", async () => {
  $("examples-button").disabled = true;
  try {
    await request("/examples", { method: "POST" });
    await loadDashboard();
    toast("6 frases em inglês prontas para estudar.");
  } catch (error) {
    notice("dashboard-error", error.message);
  } finally {
    $("examples-button").disabled = false;
  }
});
$("profile-button").addEventListener("click", () => {
  $("learner-input").value =
    state.learner === "pessoal" ? "Pessoal" : state.learner;
  $("profile-dialog").showModal();
});
$("profile-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $("learner-input");
  const learner = input.value.trim();
  if (
    !learner ||
    learner === "." ||
    learner === ".." ||
    /[\u0000-\u001f\u007f]/.test(learner)
  ) {
    input.setCustomValidity("Escolha um nome válido para o perfil.");
    input.reportValidity();
    return;
  }
  state.learner = learner === "Pessoal" ? "pessoal" : learner;
  try {
    localStorage.setItem("mnemo.learner", state.learner);
  } catch {
    /* The current tab still works. */
  }
  $("profile-dialog").close();
  state.data = null;
  $("phrase-list").replaceChildren();
  $("empty-state").hidden = true;
  for (const id of ["pending-count", "phrase-count", "word-count"])
    $(id).textContent = "—";
  loadDashboard();
});
$("learner-input").addEventListener("input", () =>
  $("learner-input").setCustomValidity(""),
);
$("start-button").addEventListener("click", startStudy);
$("reveal-button").addEventListener("click", reveal);
$("audio-button").addEventListener("click", speak);
$("retry-preview").addEventListener("click", loadCard);
$("back-button").addEventListener("click", () => {
  if (!state.saving) loadDashboard();
});
$("finish-button").addEventListener("click", loadDashboard);
$("listen-mode").disabled = !canSpeak;
$("listen-mode").title = canSpeak
  ? "Revisar ouvindo a frase"
  : "Seu navegador não oferece leitura em voz alta";
for (const mode of ["listen", "read"])
  $(`${mode}-mode`).addEventListener("click", () => {
    state.mode = mode;
    renderPrompt();
  });
for (const button of document.querySelectorAll("[data-rating]"))
  button.addEventListener("click", () => submitRating(button.dataset.rating));
$("focus-button").addEventListener("click", () => {
  const focused = document.body.classList.toggle("focus");
  $("focus-button").querySelector("span").textContent = focused
    ? "Sair do modo foco"
    : "Entrar no modo foco";
});
document.addEventListener("keydown", (event) => {
  if (
    state.screen !== "study" ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    document.querySelector("dialog[open]") ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)
  )
    return;
  if (event.code === "Space") {
    event.preventDefault();
    if (!state.revealed) reveal();
    else if (!state.pending || state.pending.rating === "good")
      submitRating("good");
  } else if (event.key.toLowerCase() === "r") {
    event.preventDefault();
    speak();
  } else if (ratings[Number(event.key) - 1]) {
    event.preventDefault();
    submitRating(ratings[Number(event.key) - 1]);
  } else if (event.key === "Escape" && !state.saving) {
    if (document.body.classList.contains("focus")) {
      document.body.classList.remove("focus");
      $("focus-button").querySelector("span").textContent =
        "Entrar no modo foco";
    } else loadDashboard();
  }
});

$("today").textContent = new Date().toLocaleDateString("pt-BR", {
  weekday: "short",
  day: "numeric",
  month: "long",
});
updateProfile();
loadDashboard();
// Keep newly due reviews visible without interrupting a session or an open form.
setInterval(() => {
  if (
    state.screen === "dashboard" &&
    !state.starting &&
    !document.hidden &&
    !document.querySelector("dialog[open]")
  )
    loadDashboard({ quiet: true });
}, 30000);
