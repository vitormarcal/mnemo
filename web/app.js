"use strict";

const $ = (id) => document.getElementById(id);
const isStatisticsPage = location.pathname === "/estatisticas";
const isPlaylistPage = location.pathname === "/playlist";
const isLibraryPage = location.pathname === "/frases";
const ratings = ["again", "hard", "good", "easy"];
const canSpeak =
  "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
const state = {
  learner: "pessoal",
  deckId: "",
  audioUrl: null,
  audioPlayer: null,
  audioLoad: 0,
  data: null,
  libraryItems: [],
  libraryCursor: null,
  libraryToken: 0,
  libraryLoading: false,
  queue: [],
  queueCounts: { new: 0, learning: 0, review: 0 },
  answerCount: 0,
  sessionAnswers: [],
  sessionStarted: null,
  undo: null,
  undoPending: null,
  reviewedIds: new Set(),
  completedIds: new Set(),
  sessionTotal: 0,
  screen: "dashboard",
  revealed: false,
  preview: null,
  pending: null,
  saving: false,
  starting: false,
  deletingDeck: false,
  mode: canSpeak ? "listen" : "read",
  token: 0,
  dashboardToken: 0,
};
try {
  state.learner = localStorage.getItem("mnemo.learner") || "pessoal";
  state.deckId = localStorage.getItem(`mnemo.deck.${state.learner}`) || "";
} catch {
  /* Storage is optional. */
}

function deckFilter() {
  return state.deckId ? `?deck_id=${encodeURIComponent(state.deckId)}` : "";
}

function renderDecks(decks) {
  const selected = decks.find((deck) => deck.id === state.deckId);
  $("delete-deck-button").disabled =
    state.deletingDeck || !selected?.can_delete;
  $("delete-deck-button").title = selected?.can_delete
    ? "Excluir este baralho, sub-baralhos, frases e histórico"
    : "Selecione um baralho. O baralho Geral é permanente.";
  $("deck-select").replaceChildren(
    new Option("Todos os baralhos", ""),
    ...decks.map((deck) => new Option(deck.name, deck.id)),
  );
  $("deck-select").value = state.deckId;
  $("phrase-deck").replaceChildren(
    ...decks.map((deck) => new Option(deck.name, deck.id)),
  );
  $("phrase-deck").value = state.deckId || decks[0]?.id || "";
}

function stopAudio() {
  state.audioLoad++;
  if (canSpeak) speechSynthesis.cancel();
  if (state.audioPlayer) {
    state.audioPlayer.pause();
    state.audioPlayer.onended = null;
    state.audioPlayer.onerror = null;
    state.audioPlayer = null;
  }
  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = null;
  $("audio-button").classList.remove("speaking");
}

class RequestError extends Error {
  constructor(message, status, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(
  path,
  {
    method = "GET",
    body,
    key,
    raw = false,
    signal,
    global = false,
    timeout = 15000,
  } = {},
) {
  let response;
  try {
    response = await fetch(
      global
        ? `/web-api${path}`
        : `/web-api/learners/${encodeURIComponent(state.learner)}${path}`,
      {
        method,
        headers: {
          "X-Mnemo-Client": "web",
          ...(body && !(body instanceof FormData)
            ? { "Content-Type": "application/json" }
            : {}),
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        ...(body
          ? { body: body instanceof FormData ? body : JSON.stringify(body) }
          : {}),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
          : AbortSignal.timeout(timeout),
      },
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new RequestError(
      "Não foi possível conectar. Confira sua conexão e tente novamente.",
      0,
    );
  }
  if (raw && response.ok) return response.blob();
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
    const messagesByCode = {
      speech_unavailable:
        "Não foi possível gerar áudio agora. Tente novamente ou anexe um arquivo.",
      speech_busy: "Há áudios sendo gerados. Tente novamente em instantes.",
      voice_unavailable: "Essa voz não está disponível. Escolha outra voz.",
      invalid_speech: "Confira a voz, a velocidade e o texto da frase.",
      audio_changed:
        "O áudio mudou em outra sessão. Atualize a lista e tente novamente.",
      protected_deck: "O baralho Geral é permanente e não pode ser excluído.",
      duplicate_phrase: "Essa frase já está cadastrada neste perfil.",
      duplicate_audio: "Este áudio já está na sua biblioteca.",
      note_changed:
        "A frase mudou em outra sessão. Feche e abra a edição novamente.",
      undo_unavailable:
        "Esta avaliação não pode mais ser desfeita. Atualize sua sessão.",
      invalid_archive:
        "Arquivo inválido ou incompatível. Use uma coleção exportada do Mnemo, mantendo seu tipo de nota e os baralhos.",
    };
    const messages = {
      403: "Abra o Mnemo neste computador usando localhost ou 127.0.0.1.",
      404: "Essa frase não está mais disponível neste perfil.",
      409: "O progresso desta frase mudou em outra sessão. Vamos atualizar sua fila.",
      413: "O áudio deve ter no máximo 10 MB.",
      422: "Confira os campos e o formato do áudio (MP3, WAV, OGG, M4A, FLAC ou WebM).",
    };
    throw new RequestError(
      messagesByCode[data.error?.code] ||
        messages[response.status] ||
        "Não foi possível concluir. Tente novamente em instantes.",
      response.status,
      data.error?.code,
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
    $(name).hidden =
      screen !== name ||
      (name === "dashboard" &&
        (isLibraryPage || isStatisticsPage || isPlaylistPage));
  $("library-page").hidden = screen !== "dashboard" || !isLibraryPage;
  $("statistics-page").hidden = screen !== "dashboard" || !isStatisticsPage;
  $("playlist-page").hidden = screen !== "dashboard" || !isPlaylistPage;
  if (screen === "dashboard") {
    document.body.classList.remove("focus");
    updateFocusButtons();
  }
  if (screen !== "study") {
    stopAudio();
    state.token++;
  }
  $("profile-button").disabled = screen === "study";
  window.scrollTo({ top: 0, behavior: "instant" });
}

function updateProfile() {
  const label = state.learner === "pessoal" ? "Pessoal" : state.learner;
  $("profile-label").textContent =
    `Perfil: ${label.length > 22 ? `${label.slice(0, 20)}…` : label}`;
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
  const content = phrase.note.content;
  return {
    question:
      typeof content.question === "string"
        ? phrase.card.reverse
          ? content.answer
          : content.question
        : "Conteúdo sem pergunta",
    explanation:
      typeof content.explanation === "string" ? content.explanation : "",
    answer:
      typeof content.answer === "string"
        ? phrase.card.reverse
          ? content.question
          : content.answer
        : "Este item não tem uma resposta em texto.",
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
    if (phrase.card.reverse)
      text.append(element("span", "reverse-badge", "Reverso"));
    if (phrase.note.source) {
      const source = element("p", "field-help");
      storySourceLink(source, phrase.note.source);
      text.append(source);
    }
    const isNew = phrase.card.state === "new";
    const due = new Date(phrase.card.next_review_at) <= new Date();
    let status = "Agendada";
    if (isNew) status = "Nova";
    else if (["learning", "relearning"].includes(phrase.card.state))
      status = "Aprendendo";
    else if (due) status = "Revisar";
    if (phrase.card.suspended) status = "Suspensa";
    const badge = element(
      "span",
      `phrase-state${isNew ? " new" : due ? " due" : ""}`,
      status,
    );
    badge.title = `Próxima revisão: ${new Date(phrase.card.next_review_at).toLocaleString("pt-BR")}`;
    const move = element("select", "phrase-deck-select");
    move.setAttribute("aria-label", `Baralho de ${content.question}`);
    move.title = "Mover para outro baralho";
    move.append(
      ...(state.data?.decks || []).map(
        (deck) => new Option(deck.name, deck.id),
      ),
    );
    move.value = phrase.card.deck_id || "";
    move.addEventListener("change", async () => {
      move.disabled = true;
      try {
        await request(`/cards/${phrase.card.id}/deck`, {
          method: "PATCH",
          body: { deck_id: move.value },
        });
        await loadDashboard({ quiet: true });
      } catch (error) {
        move.value = phrase.card.deck_id || "";
        toast(error.message);
      } finally {
        move.disabled = false;
      }
    });
    const audioAction = element(
      "button",
      "text-button phrase-audio-action",
      phrase.card.reverse
        ? phrase.note.content.audio_url
          ? "Trocar áudio da resposta"
          : "Gerar áudio da resposta"
        : phrase.note.content.audio_url
          ? "Trocar áudio"
          : "Gerar áudio",
    );
    audioAction.type = "button";
    audioAction.addEventListener("click", () =>
      speechUi.openRegenerate(phrase),
    );
    const actions = element("div", "phrase-actions");
    const edit = element("button", "text-button", "Editar");
    edit.addEventListener("click", () => openEdit(phrase));
    const suspend = element(
      "button",
      "text-button",
      phrase.card.suspended ? "Retomar" : "Suspender",
    );
    suspend.addEventListener("click", async () => {
      suspend.disabled = true;
      try {
        await request(`/cards/${phrase.card.id}/suspension`, {
          method: "PATCH",
          body: { suspended: !phrase.card.suspended },
        });
        await loadDashboard({ quiet: true });
      } catch (error) {
        toast(error.message);
      } finally {
        suspend.disabled = false;
      }
    });
    actions.append(move, audioAction, edit, suspend);
    row.append(text, actions, badge);
    fragment.append(row);
  }
  $("phrase-list").replaceChildren(fragment);
}

async function loadLibrary({ append = false } = {}) {
  const token = ++state.libraryToken;
  const learner = state.learner;
  const deck = state.deckId;
  const params = new URLSearchParams({ limit: "50" });
  if (deck) params.set("deck_id", deck);
  if (append && state.libraryCursor) params.set("before", state.libraryCursor);
  state.libraryLoading = true;
  $("load-more").disabled = true;
  $("library-loading").hidden = false;
  notice("library-error", "");
  $("library-feedback").hidden = true;
  if (!append) {
    state.libraryItems = [];
    state.libraryCursor = null;
    $("load-more").hidden = true;
    renderLibrary([]);
  }
  try {
    const page = await request(`/phrases?${params}`);
    if (
      token !== state.libraryToken ||
      learner !== state.learner ||
      deck !== state.deckId ||
      state.screen !== "dashboard"
    )
      return;
    state.libraryItems = append
      ? [...state.libraryItems, ...page.items]
      : page.items;
    state.libraryCursor = page.next_cursor;
    renderLibrary(state.libraryItems);
    $("load-more").hidden = !page.next_cursor;
  } catch (error) {
    if (
      token === state.libraryToken &&
      learner === state.learner &&
      deck === state.deckId
    ) {
      notice("library-error", error.message);
      $("library-feedback").hidden = false;
    }
  } finally {
    if (token === state.libraryToken) {
      state.libraryLoading = false;
      $("library-loading").hidden = true;
      $("load-more").disabled = false;
    }
  }
}

$("load-more").addEventListener("click", () => {
  if (!state.libraryLoading && state.libraryCursor)
    loadLibrary({ append: true });
});
$("retry-library").addEventListener("click", () => {
  if (!state.libraryLoading)
    loadLibrary({ append: Boolean(state.libraryCursor) });
});

async function loadDashboard({ quiet = false, refreshLibrary = true } = {}) {
  if (!quiet) show("dashboard");
  updateProfile();
  if (isPlaylistPage) window.dispatchEvent(new Event("mnemo:playlist-context"));
  const token = ++state.dashboardToken;
  const learner = state.learner;
  $("stats").setAttribute("aria-busy", "true");
  $("start-button").disabled = true;
  notice("dashboard-error", "");
  try {
    let data;
    try {
      data = await request(`/dashboard${deckFilter()}`);
    } catch (error) {
      if (
        error.status !== 404 ||
        !state.deckId ||
        learner !== state.learner ||
        token !== state.dashboardToken
      )
        throw error;
      // A database reset can remove a deck still selected in this browser.
      state.deckId = "";
      try {
        localStorage.removeItem(`mnemo.deck.${learner}`);
      } catch {
        /* Storage is optional. */
      }
      data = await request("/dashboard");
    }
    if (
      learner !== state.learner ||
      token !== state.dashboardToken ||
      state.screen !== "dashboard"
    )
      return;
    state.data = data;
    renderDecks(data.decks);
    $("pending-count").textContent = data.pending;
    $("phrase-count").textContent = data.phrases;
    $("card-count").textContent = data.total_cards;
    $("word-count").textContent = data.unique_words;
    $("library-count").textContent = data.phrases;
    $("start-button").disabled = state.deletingDeck || !data.pending;
    $("start-button").firstChild.textContent = data.pending
      ? "Revisar agora "
      : "Tudo em dia ";
    $("empty-state").hidden = data.phrases > 0;
    $("next-review").textContent =
      data.next_review_at && !data.pending
        ? `Próxima revisão: ${new Date(data.next_review_at).toLocaleString("pt-BR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
        : "";
    if (refreshLibrary && isLibraryPage) await loadLibrary();
    if (isPlaylistPage)
      window.dispatchEvent(new Event("mnemo:playlist-context"));
    if (isStatisticsPage)
      window.dispatchEvent(new Event("mnemo:statistics-refresh"));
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

function renderPrompt() {
  const phrase = state.queue[0];
  if (!phrase) return;
  const content = phraseContent(phrase);
  $("question").textContent = content.question;
  const reverse = Boolean(phrase.card.reverse);
  $("study-direction").hidden = !reverse;
  $("question").hidden = !reverse && !state.revealed && state.mode === "listen";
  $("question-mask").hidden =
    reverse || state.revealed || state.mode === "read";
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
  storySourceLink(
    $("study-source"),
    state.revealed ? phrase.note.source : null,
  );
  $("explanation").textContent = content.explanation;
  $("explanation").hidden = !state.revealed || !content.explanation;
  $("reveal-button").hidden = state.revealed;
  $("ratings").hidden = !state.revealed;
  $("listen-mode").classList.toggle(
    "active",
    !reverse && state.mode === "listen",
  );
  $("listen-mode").setAttribute(
    "aria-pressed",
    !reverse && state.mode === "listen",
  );
  $("read-mode").classList.toggle("active", reverse || state.mode === "read");
  $("read-mode").setAttribute("aria-pressed", reverse || state.mode === "read");
  const hasAudio = Boolean(phrase.note.content.audio_url);
  $("audio-button").disabled =
    (reverse && !state.revealed) || (!canSpeak && !hasAudio);
  $("listen-mode").disabled = reverse || (!canSpeak && !hasAudio);
  $("audio-button").title =
    reverse && !state.revealed
      ? "O áudio da resposta estará disponível após revelar"
      : hasAudio
        ? "Reproduzir áudio anexado (R)"
        : canSpeak
          ? "Ouvir frase (R)"
          : "Seu navegador não oferece leitura em voz alta";
}

function renderUndo() {
  for (const button of document.querySelectorAll(".undo-review")) {
    button.hidden = !state.undo;
    button.disabled = state.saving || Boolean(state.pending);
    button.textContent = state.undoPending
      ? "Tentar desfazer novamente"
      : "Desfazer avaliação";
  }
}

async function undoReview() {
  if (!state.undo || state.saving || state.pending) return;
  state.undoPending ||= {
    reviewId: state.undo.review_id,
    key: crypto.randomUUID(),
  };
  state.saving = true;
  renderUndo();
  renderRatings();
  $("back-button").disabled = true;
  $("finish-button").disabled = true;
  $("profile-button").disabled = true;
  notice("undo-error", "");
  try {
    await request("/reviews/undo", {
      method: "POST",
      key: state.undoPending.key,
      body: { review_id: state.undoPending.reviewId },
    });
    const queue = await request(`/queue${deckFilter()}`);
    state.sessionAnswers = state.sessionAnswers.filter(
      (a) => a.reviewId !== state.undoPending.reviewId,
    );
    state.reviewedIds = new Set(state.sessionAnswers.map((a) => a.cardId));
    state.completedIds.delete(state.undo.card_id);
    state.answerCount = state.sessionAnswers.length;
    state.queue = queue.items;
    state.queueCounts = queue.counts;
    state.undo = queue.undo;
    state.undoPending = null;
    state.saving = false;
    show("study");
    await loadCard();
  } catch (error) {
    if (error.status === 409 || error.status === 404) {
      state.undo = null;
      state.undoPending = null;
      await loadDashboard();
      toast(error.message);
    } else {
      notice(
        state.screen === "study" ? "study-error" : "undo-error",
        error.message,
      );
    }
  } finally {
    state.saving = false;
    $("back-button").disabled = false;
    $("finish-button").disabled = false;
    $("profile-button").disabled = state.screen === "study";
    renderUndo();
    renderRatings();
  }
}
for (const button of document.querySelectorAll(".undo-review"))
  button.addEventListener("click", undoReview);

function renderRatings() {
  for (const button of document.querySelectorAll("[data-rating]")) {
    const rating = button.dataset.rating;
    const choice = state.preview?.choices.find(
      (option) => option.rating === rating,
    );
    button.disabled =
      state.saving ||
      Boolean(state.undoPending) ||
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
          ? choice.label
          : "Carregando…";
  }
}

function renderCompletion() {
  const count = state.reviewedIds.size;
  const seconds = Math.max(
    0,
    Math.round((performance.now() - state.sessionStarted) / 1000),
  );
  const duration =
    seconds < 60
      ? `${seconds} ${seconds === 1 ? "segundo" : "segundos"}`
      : `${Math.floor(seconds / 60)} ${seconds < 120 ? "minuto" : "minutos"}`;
  const average = new Intl.NumberFormat("pt-BR", {
    maximumFractionDigits: 1,
  }).format(count ? seconds / count : 0);
  $("completion-message").textContent =
    `Você revisou ${count} ${count === 1 ? "frase" : "frases"} em ${duration} (${average}s/frase)`;
  const newAnswers = state.sessionAnswers.filter((answer) => answer.wasNew);
  const rate = (answers) =>
    `${Math.round((100 * answers.filter((answer) => answer.rating !== "again").length) / answers.length)}%`;
  $("completion-rate").textContent = state.sessionAnswers.length
    ? rate(state.sessionAnswers)
    : "—";
  $("completion-new-result").hidden = !newAnswers.length;
  $("completion-new-rate").textContent = newAnswers.length
    ? rate(newAnswers)
    : "";
  updateFocusButtons();
}

async function loadCard() {
  stopAudio();
  renderUndo();
  if (!state.queue.length) {
    show("completion");
    renderCompletion();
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
  const { new: newCount, learning, review } = state.queueCounts;
  const pending = newCount + learning + review;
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
    `${newCount} novas, ${learning} em aprendizagem, ${review} revisões`,
  );
  $("review-position").textContent =
    `${state.answerCount + 1} / ${Math.max(state.sessionTotal, state.answerCount + pending)}`;
  $("progress-fill").max = Math.max(1, state.sessionTotal);
  $("progress-fill").value = state.completedIds.size;
  renderPrompt();
  renderRatings();
  $("reveal-button").focus();
  void speak();
  try {
    const id = state.queue[0].card.id;
    const preview = await request(`/cards/${id}/preview${deckFilter()}`, {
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
    const queue = await request(`/queue${deckFilter()}`);
    if (!queue.items.length) {
      await loadDashboard();
      toast("Tudo em dia. Volte quando sua próxima revisão chegar.");
      return;
    }
    state.queue = queue.items;
    state.queueCounts = queue.counts;
    state.answerCount = 0;
    state.sessionAnswers = [];
    state.sessionStarted = performance.now();
    state.undo = queue.undo;
    state.undoPending = null;
    state.reviewedIds = new Set();
    state.completedIds = new Set();
    state.sessionTotal =
      queue.counts.new + queue.counts.learning + queue.counts.review;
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
    state.undoPending ||
    state.saving ||
    (state.pending && state.pending.rating !== rating)
  )
    return;
  const id = state.queue[0].card.id;
  if (!state.pending)
    state.pending = {
      rating,
      wasNew: state.queue[0].card.state === "new",
      key: crypto.randomUUID(),
      version: state.preview.version,
      reviewToken: state.preview.review_token,
    };
  const attempt = state.pending;
  state.saving = true;
  renderRatings();
  notice("study-error", "");
  $("back-button").disabled = true;
  try {
    const result = await request(`/cards/${id}/reviews`, {
      method: "POST",
      key: attempt.key,
      body: {
        rating: attempt.rating,
        expected_version: attempt.version,
        review_token: attempt.reviewToken,
      },
    });
    const queue = await request(`/queue${deckFilter()}`);
    state.undo = queue.undo;
    state.sessionAnswers.push({
      cardId: id,
      reviewId: result.review_id,
      rating: attempt.rating,
      wasNew: attempt.wasNew,
    });
    state.reviewedIds.add(id);
    state.answerCount++;
    if (result.card?.state === "review") state.completedIds.add(id);
    state.sessionTotal = Math.max(
      state.sessionTotal,
      state.completedIds.size +
        queue.counts.new +
        queue.counts.learning +
        queue.counts.review,
    );
    state.queue = queue.items;
    state.queueCounts = queue.counts;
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
    renderUndo();
    renderRatings();
  }
}

async function speak() {
  if (state.screen !== "study") return;
  const phrase = state.queue[0];
  if (phrase.card.reverse && !state.revealed) return;
  if (phrase.note.content.audio_url) {
    const token = state.token;
    const load = ++state.audioLoad;
    if (canSpeak) speechSynthesis.cancel();
    if (state.audioPlayer) {
      state.audioPlayer.pause();
      state.audioPlayer.currentTime = 0;
    }
    try {
      if (!state.audioUrl) {
        const blob = await request(`/notes/${phrase.note.id}/audio`, {
          raw: true,
        });
        if (
          token !== state.token ||
          load !== state.audioLoad ||
          state.screen !== "study"
        )
          return;
        state.audioUrl = URL.createObjectURL(blob);
      }
      const player = state.audioPlayer || new Audio(state.audioUrl);
      state.audioPlayer = player;
      player.onended = () => $("audio-button").classList.remove("speaking");
      player.onerror = () => {
        $("audio-button").classList.remove("speaking");
        toast("Não foi possível reproduzir este arquivo de áudio.");
      };
      await player.play();
      if (token === state.token && load === state.audioLoad)
        $("audio-button").classList.add("speaking");
    } catch {
      if (token === state.token)
        toast("Não foi possível reproduzir o áudio. Tente novamente.");
    }
    return;
  }
  if (!canSpeak) return;
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(phrase.note.content.question);
  utterance.lang = "en-US";
  utterance.rate = 0.9;
  const voice = speechSynthesis
    .getVoices()
    .find((voice) => voice.lang.toLowerCase() === utterance.lang.toLowerCase());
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

let phraseCheckTimer;
let phraseCheckController;
let phraseCheckGeneration = 0;
let duplicateFound = false;
let phraseSaving = false;
let phraseEditingNote = null;
let phraseCurrentAudioUrl = null;

function syncPhraseSaveButton() {
  $("save-phrase").disabled = phraseSaving || duplicateFound;
}

function clearPhraseCheck() {
  clearTimeout(phraseCheckTimer);
  phraseCheckController?.abort();
  phraseCheckController = null;
  phraseCheckGeneration++;
  duplicateFound = false;
  $("phrase-question").removeAttribute("aria-invalid");
  $("phrase-question").removeAttribute("aria-busy");
  $("phrase-check").classList.remove("duplicate");
  notice("phrase-check", "");
  syncPhraseSaveButton();
}

function showPhraseDuplicate(deckName) {
  duplicateFound = true;
  $("phrase-question").setAttribute("aria-invalid", "true");
  $("phrase-check").classList.add("duplicate");
  notice(
    "phrase-check",
    deckName
      ? `Essa frase já existe no baralho “${deckName}”.`
      : "Essa frase já está cadastrada neste perfil.",
  );
  syncPhraseSaveButton();
}

function schedulePhraseCheck(delay = 350) {
  clearPhraseCheck();
  if (!$("phrase-dialog").open || !$("phrase-question").value.trim()) return;
  const generation = phraseCheckGeneration;
  const learner = state.learner;
  const question = $("phrase-question").value;
  phraseCheckTimer = setTimeout(async () => {
    const controller = new AbortController();
    phraseCheckController = controller;
    $("phrase-question").setAttribute("aria-busy", "true");
    notice("phrase-check", "Verificando…");
    try {
      const result = await request("/phrases/check", {
        method: "POST",
        body: { question },
        signal: controller.signal,
      });
      if (
        generation !== phraseCheckGeneration ||
        learner !== state.learner ||
        !$("phrase-dialog").open
      )
        return;
      notice("phrase-check", "");
      if (result.exists && result.note_id !== phraseEditingNote?.id)
        showPhraseDuplicate(result.deck_name);
    } catch {
      if (
        generation !== phraseCheckGeneration ||
        controller.signal.aborted ||
        !$("phrase-dialog").open
      )
        return;
      notice(
        "phrase-check",
        "Não foi possível verificar agora. A frase será verificada ao salvar.",
      );
    } finally {
      if (generation === phraseCheckGeneration)
        $("phrase-question").removeAttribute("aria-busy");
    }
  }, delay);
}

$("phrase-question").addEventListener("input", (event) => {
  if (event.isComposing) clearPhraseCheck();
  else schedulePhraseCheck();
});
$("phrase-question").addEventListener("compositionend", () =>
  schedulePhraseCheck(),
);
$("phrase-form").addEventListener("reset", clearPhraseCheck);
$("phrase-dialog").addEventListener("close", clearPhraseCheck);

let phraseStorySource = null;
let clipObjectUrl = null,
  clipController = null,
  clipPreviewTimer = null,
  clipPreviewing = false,
  clipPreviewEpoch = 0,
  clipLoadGeneration = 0;
const clipPlayer = $("story-clip-audio");
let clipBounds = { start: 0, end: 0 },
  clipView = { start: 0, end: 0 };
function clipTime(seconds) {
  const tenths = Math.max(0, Math.round(seconds * 10));
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, "0")}.${tenths % 10}`;
}
function clipPercent(time) {
  return Math.max(
    0,
    Math.min(
      100,
      ((time - clipView.start) / (clipView.end - clipView.start)) * 100,
    ),
  );
}
function updateClipPlayhead() {
  if (!Number.isFinite(clipPlayer.duration)) return;
  $("story-clip-clock").textContent =
    `${clipTime(clipPlayer.currentTime)} / ${clipTime(clipPlayer.duration)}`;
  $("story-clip-play").textContent = clipPlayer.paused
    ? "Reproduzir"
    : "Pausar";
  $("story-clip-playhead").hidden =
    clipPlayer.currentTime < clipView.start ||
    clipPlayer.currentTime > clipView.end;
  $("story-clip-playhead").style.left =
    `${clipPercent(clipPlayer.currentTime)}%`;
  $("story-clip-seek").setAttribute(
    "aria-valuenow",
    String(clipPlayer.currentTime),
  );
  $("story-clip-seek").setAttribute(
    "aria-valuemax",
    String(clipPlayer.duration),
  );
  $("story-clip-seek").setAttribute(
    "aria-valuetext",
    clipTime(clipPlayer.currentTime),
  );
}
function renderClipTimeline() {
  const { start, end } = clipBounds;
  const duration = clipPlayer.duration;
  if (!Number.isFinite(duration) || clipView.end <= clipView.start) return;
  for (const edge of ["start", "end"]) {
    const pin = $("story-clip-pin-" + edge);
    pin.style.left = `calc(${clipPercent(clipBounds[edge])}% + ${16 - clipPercent(clipBounds[edge]) * 0.32}px)`;
    pin.setAttribute("aria-valuenow", String(clipBounds[edge]));
    pin.setAttribute("aria-valuetext", clipTime(clipBounds[edge]));
    pin.setAttribute(
      "aria-valuemin",
      String(edge === "start" ? 0 : start + 0.1),
    );
    pin.setAttribute(
      "aria-valuemax",
      String(edge === "start" ? end - 0.1 : duration),
    );
    $("story-clip-" + edge).value = clipTime(clipBounds[edge]);
  }
  $("story-clip-selection").style.left = `${clipPercent(start)}%`;
  $("story-clip-selection").style.width =
    `${clipPercent(end) - clipPercent(start)}%`;
  $("story-clip-view-start").textContent = clipTime(clipView.start);
  $("story-clip-view-end").textContent = clipTime(clipView.end);
  $("story-clip-zoom").textContent =
    clipView.end - clipView.start < duration - 0.1
      ? "Ver áudio inteiro"
      : "Ampliar seleção";
  $("story-clip-zoom").hidden = duration <= 20;
  updateClipPlayhead();
}
function focusClipSelection() {
  const duration = clipPlayer.duration;
  const width = Math.min(
    duration,
    Math.max(20, (clipBounds.end - clipBounds.start) * 4),
  );
  clipView.start = Math.max(
    0,
    Math.min(duration - width, clipBounds.start - width / 4),
  );
  clipView.end = clipView.start + width;
  renderClipTimeline();
}
function setClipBoundary(edge, value) {
  const duration = clipPlayer.duration;
  if (!Number.isFinite(duration) || !Number.isFinite(value)) return;
  const gap = Math.min(0.1, duration);
  const rounded = Math.round(value * 10) / 10;
  clipBounds[edge] =
    edge === "start"
      ? Math.max(0, Math.min(clipBounds.end - gap, rounded))
      : Math.min(duration, Math.max(clipBounds.start + gap, rounded));
  if (clipBounds[edge] < clipView.start || clipBounds[edge] > clipView.end)
    focusClipSelection();
  updateClipSummary();
}
function clipTimeAtPointer(event) {
  const rect = $("story-clip-timeline").getBoundingClientRect();
  const fraction = Math.max(
    0,
    Math.min(1, (event.clientX - rect.left - 16) / (rect.width - 32)),
  );
  return clipView.start + fraction * (clipView.end - clipView.start);
}
for (const edge of ["start", "end"]) {
  const pin = $("story-clip-pin-" + edge);
  pin.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || $("story-clip-controls").disabled) return;
    event.preventDefault();
    pin.focus({ preventScroll: true });
    pin.setPointerCapture(event.pointerId);
    stopClipPreview();
  });
  pin.addEventListener("pointermove", (event) => {
    if (pin.hasPointerCapture(event.pointerId))
      setClipBoundary(edge, clipTimeAtPointer(event));
  });
  const release = (event) => {
    if (pin.hasPointerCapture(event.pointerId))
      pin.releasePointerCapture(event.pointerId);
  };
  pin.addEventListener("pointerup", release);
  pin.addEventListener("pointercancel", release);
  pin.addEventListener("keydown", (event) => {
    const delta = {
      ArrowLeft: -0.1,
      ArrowDown: -0.1,
      ArrowRight: 0.1,
      ArrowUp: 0.1,
      PageDown: -1,
      PageUp: 1,
    }[event.key];
    if (delta === undefined && !["Home", "End"].includes(event.key)) return;
    event.preventDefault();
    setClipBoundary(
      edge,
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? clipPlayer.duration
          : clipBounds[edge] + delta,
    );
  });
}
$("story-clip-seek").addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || $("story-clip-controls").disabled) return;
  stopClipPreview();
  clipPlayer.currentTime = clipTimeAtPointer(event);
  updateClipPlayhead();
});
$("story-clip-seek").addEventListener("keydown", (event) => {
  if (
    $("story-clip-controls").disabled ||
    !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
  )
    return;
  event.preventDefault();
  stopClipPreview();
  clipPlayer.currentTime =
    event.key === "Home"
      ? clipView.start
      : event.key === "End"
        ? clipView.end
        : Math.max(
            0,
            Math.min(
              clipPlayer.duration,
              clipPlayer.currentTime + (event.key === "ArrowLeft" ? -1 : 1),
            ),
          );
  updateClipPlayhead();
});
$("story-clip-play").addEventListener("click", async () => {
  if (!clipPlayer.paused) {
    stopClipPreview();
    return;
  }
  try {
    await clipPlayer.play();
  } catch {
    notice("story-clip-error", "Não foi possível reproduzir o áudio.");
  }
});
$("story-clip-zoom").addEventListener("click", () => {
  if (clipView.end - clipView.start < clipPlayer.duration - 0.1) {
    clipView = { start: 0, end: clipPlayer.duration };
    renderClipTimeline();
  } else focusClipSelection();
});
for (const event of ["timeupdate", "play", "pause", "seeked"])
  clipPlayer.addEventListener(event, updateClipPlayhead);

function stopClipPreview() {
  clipPreviewEpoch++;
  clearTimeout(clipPreviewTimer);
  clipPreviewing = false;
  clipPlayer.pause();
}
function clearStoryClip() {
  clipLoadGeneration++;
  stopClipPreview();
  clipController?.abort();
  clipController = null;
  clipPlayer.removeAttribute("src");
  clipPlayer.load();
  if (clipObjectUrl) URL.revokeObjectURL(clipObjectUrl);
  clipObjectUrl = null;
  $("story-clip-section").hidden = true;
  $("story-clip-enabled").checked = false;
  $("story-clip-editor").hidden = true;
  $("story-clip-controls").disabled = true;
  $("phrase-audio").disabled = false;
  notice("story-clip-error", "");
}
function storyClipValues() {
  const { start, end } = clipBounds;
  const duration = clipPlayer.duration;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    !Number.isFinite(duration) ||
    start < 0 ||
    end <= start ||
    end > duration + 0.05
  )
    throw new Error(
      "Informe um início menor que o fim, dentro da duração da história.",
    );
  return { start, end };
}
function updateClipSummary() {
  renderClipTimeline();
  if (clipPreviewing) stopClipPreview();
  try {
    const { start, end } = storyClipValues();
    $("story-clip-summary").textContent =
      `Trecho: ${start.toFixed(1)} s → ${end.toFixed(1)} s · ${(end - start).toFixed(1)} s`;
    $("story-clip-preview").disabled = false;
    notice("story-clip-error", "");
  } catch (error) {
    $("story-clip-summary").textContent = "";
    $("story-clip-preview").disabled = true;
    notice("story-clip-error", error.message);
  }
}
$("story-clip-enabled").addEventListener("change", async () => {
  const generation = ++clipLoadGeneration;
  clipController?.abort();
  const enabled = $("story-clip-enabled").checked;
  $("story-clip-editor").hidden = !enabled;
  $("phrase-audio").disabled = enabled;
  if (enabled) {
    $("audio-preview").pause();
    $("phrase-current-audio").pause();
  }
  speechUi.uploadChanged();
  stopClipPreview();
  if (!enabled || !phraseStorySource) return;
  if (clipPlayer.getAttribute("src")) return;
  const story = phraseStorySource;
  clipController = new AbortController();
  notice("story-clip-error", "Carregando áudio da história…");
  try {
    let url = story.audioUrl;
    if (!url) {
      const blob = await request(`/audio-library/${story.audio_id}/audio`, {
        raw: true,
        signal: clipController.signal,
        timeout: 120000,
      });
      if (phraseStorySource !== story || generation !== clipLoadGeneration)
        return;
      clipObjectUrl = URL.createObjectURL(blob);
      url = clipObjectUrl;
    }
    if (phraseStorySource !== story || generation !== clipLoadGeneration)
      return;
    clipPlayer.src = url;
    clipPlayer.load();
  } catch (error) {
    if (phraseStorySource === story && generation === clipLoadGeneration) {
      notice("story-clip-error", error.message);
      $("story-clip-enabled").checked = false;
      $("phrase-audio").disabled = false;
      speechUi.uploadChanged();
    }
  }
});
clipPlayer.addEventListener("loadedmetadata", () => {
  if (!phraseStorySource || !Number.isFinite(clipPlayer.duration)) return;
  const duration = clipPlayer.duration;
  const saved = phraseStorySource.clip;
  const start = Math.max(
    0,
    Math.min(saved?.start ?? phraseStorySource.position ?? 0, duration - 0.1),
  );
  clipBounds = saved
    ? { start, end: Math.min(duration, saved.end) }
    : {
        start,
        end: Math.floor(Math.min(duration, start + 5) * 10) / 10 || duration,
      };

  focusClipSelection();
  clipPlayer.currentTime = start;
  $("story-clip-controls").disabled = false;
  updateClipSummary();
  $("story-clip-editor").scrollIntoView({ block: "nearest" });
});
clipPlayer.addEventListener("error", () => {
  if (phraseStorySource && clipPlayer.getAttribute("src")) {
    $("story-clip-controls").disabled = true;
    clipPlayer.removeAttribute("src");
    notice(
      "story-clip-error",
      "Não foi possível carregar o áudio. Desmarque e marque a opção para tentar novamente.",
    );
  }
});
for (const edge of ["start", "end"]) {
  $("story-clip-mark-" + edge).addEventListener("click", () => {
    setClipBoundary(edge, clipPlayer.currentTime);
  });
}
for (const button of document.querySelectorAll("[data-clip-edge]"))
  button.addEventListener("click", () => {
    const edge = button.dataset.clipEdge;
    setClipBoundary(edge, clipBounds[edge] + Number(button.dataset.clipStep));
  });
$("story-clip-preview").addEventListener("click", async () => {
  try {
    const { start, end } = storyClipValues();
    stopClipPreview();
    clipPlayer.currentTime = start;
    const epoch = clipPreviewEpoch;
    clipPreviewing = true;
    await clipPlayer.play();
    if (epoch !== clipPreviewEpoch) return;
    clipPreviewTimer = setTimeout(
      stopClipPreview,
      ((end - start) / clipPlayer.playbackRate) * 1000,
    );
  } catch (error) {
    notice("story-clip-error", error.message);
  }
});
clipPlayer.addEventListener("timeupdate", () => {
  if (clipPreviewing && clipPlayer.currentTime >= clipBounds.end)
    stopClipPreview();
});
function storySourceLink(container, source) {
  container.replaceChildren();
  container.hidden = !source;
  if (!source) return;
  const link = element("a", "", source.title);
  link.href = `/playlist?audio=${encodeURIComponent(source.audio_id)}`;
  container.append("História de origem: ", link);
}
function openPhraseFromStory(story) {
  clearStoryClip();
  $("phrase-form").reset();
  phraseStorySource = story;
  $("story-clip-section").hidden = false;
  openPhraseDialog();
  $("phrase-question").value = story.text;
  $("phrase-source").textContent = `História de origem: ${story.title}`;
  $("phrase-source").hidden = false;
  try {
    const deck = localStorage.getItem(`mnemo.story-card.deck.${state.learner}`);
    if ([...$("phrase-deck").options].some((option) => option.value === deck))
      $("phrase-deck").value = deck;
  } catch {}
  $("story-clip-enabled").checked = true;
  $("story-clip-enabled").dispatchEvent(new Event("change"));
  schedulePhraseCheck(0);
  $("phrase-answer").focus();
}
async function openPhraseForEdit(note, selectedStory = null) {
  clearStoryClip();
  $("phrase-form").reset();
  phraseEditingNote = note;
  const source = note.source;
  phraseStorySource = source
    ? {
        audio_id: source.audio_id,
        title: source.title,
        anchor:
          source.anchor ||
          (source.audio_id === selectedStory?.audio_id
            ? selectedStory.anchor
            : null),
        clip: source.clip,
        position: source.clip?.start || 0,
        audioUrl:
          source.audio_id === selectedStory?.audio_id
            ? selectedStory.audioUrl
            : null,
      }
    : selectedStory;
  openPhraseDialog();
  $("phrase-question").value = note.content.question;
  $("phrase-answer").value = note.content.answer;
  $("phrase-explanation").value = note.content.explanation || "";
  $("phrase-reverse").checked = note.reverse_enabled;
  $("generate-audio").checked = false;
  speechUi.uploadChanged();
  if (phraseStorySource) {
    storySourceLink($("phrase-source"), phraseStorySource);
    $("story-clip-section").hidden = false;
    if (source?.clip) {
      clipBounds = { ...source.clip };
      $("story-clip-enabled").checked = true;
      $("story-clip-enabled").dispatchEvent(new Event("change"));
    }
  }
  schedulePhraseCheck(0);
  // Read the existing deck for display without moving either card.
  request("/phrases/check", {
    method: "POST",
    body: { question: note.content.question },
  })
    .then((result) => {
      if (phraseEditingNote !== note) return;
      const option = [...$("phrase-deck").options].find(
        (o) => o.textContent === result.deck_name,
      );
      if (option) $("phrase-deck").value = option.value;
      speechUi.openEditor();
    })
    .catch(() => {});
  if (note.content.audio_url) {
    try {
      const blob = await request(`/notes/${note.id}/audio`, { raw: true });
      if (phraseEditingNote !== note || !$("phrase-dialog").open) return;
      phraseCurrentAudioUrl = URL.createObjectURL(blob);
      $("phrase-current-audio").src = phraseCurrentAudioUrl;
      $("phrase-current-audio").hidden = false;
    } catch (error) {
      if (phraseEditingNote === note) notice("form-error", error.message);
    }
  }
}
$("phrase-dialog").addEventListener("close", () => {
  $("phrase-current-audio").pause();
  $("phrase-current-audio").removeAttribute("src");
  $("phrase-current-audio").load();
  $("phrase-current-audio").hidden = true;
  if (phraseCurrentAudioUrl) URL.revokeObjectURL(phraseCurrentAudioUrl);
  phraseCurrentAudioUrl = null;
  if (phraseStorySource || phraseEditingNote) {
    $("phrase-form").reset();
    phraseStorySource = null;
  }
  phraseEditingNote = null;
  $("phrase-deck").disabled = false;
  $("phrase-reverse").disabled = false;
  $("phrase-source").hidden = true;
  clearStoryClip();
  speechUi.uploadChanged();
});
function openPhraseDialog() {
  $("phrase-dialog-title").textContent = phraseEditingNote
    ? "Editar frase"
    : "Adicionar frase";
  $("save-phrase").firstChild.textContent = phraseEditingNote
    ? "Salvar alterações "
    : "Adicionar frase ";
  $("phrase-edit-help").hidden = !phraseEditingNote;
  $("phrase-deck").disabled = Boolean(phraseEditingNote);
  $("phrase-reverse").disabled = Boolean(phraseEditingNote);
  if (state.data) renderDecks(state.data.decks);
  notice("form-error", "");
  notice("form-success", "");
  $("phrase-dialog").showModal();
  schedulePhraseCheck(0);
  speechUi.openEditor();
}
$("add-button").addEventListener("click", openPhraseDialog);
$("empty-add-button").addEventListener("click", openPhraseDialog);
for (const button of document.querySelectorAll("[data-close]"))
  button.addEventListener("click", () => {
    if (
      speechUi.canClose(button.dataset.close) &&
      managementCanClose(button.dataset.close) &&
      !(button.dataset.close === "phrase-dialog" && phraseSaving)
    )
      $(button.dataset.close).close();
  });
for (const dialog of document.querySelectorAll("dialog"))
  dialog.addEventListener("click", (event) => {
    if (
      event.target === dialog &&
      speechUi.canClose(dialog.id) &&
      managementCanClose(dialog.id) &&
      !(dialog.id === "phrase-dialog" && phraseSaving)
    ) {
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
  const story = phraseStorySource;
  const editing = phraseEditingNote;
  const values = new FormData(event.currentTarget);
  values.set("reverse", JSON.stringify($("phrase-reverse").checked));
  if (story) {
    values.set("source_audio_id", story.audio_id);
    if (story.anchor) values.set("source_anchor", JSON.stringify(story.anchor));
  }
  const question = values.get("question").trim();
  const answer = values.get("answer").trim();
  if (!question || !answer) {
    notice("form-error", "Preencha a frase e a tradução.");
    return;
  }
  const clipping = Boolean(story && $("story-clip-enabled").checked);
  const retainingClip = Boolean(
    editing &&
    clipping &&
    story.clip &&
    clipBounds.start === story.clip.start &&
    clipBounds.end === story.clip.end,
  );
  if (clipping && !retainingClip) {
    try {
      values.set("source_clip", JSON.stringify(storyClipValues()));
      values.delete("audio");
      stopClipPreview();
    } catch (error) {
      notice("form-error", error.message);
      return;
    }
  }
  phraseSaving = true;
  const speech = clipping ? null : speechUi.creationSettings();
  if (speech) values.set("speech", JSON.stringify(speech));
  $("phrase-fields").disabled = true;
  $("save-phrase").firstChild.textContent =
    clipping && !retainingClip
      ? "Recortando áudio… "
      : speech
        ? "Gerando áudio… "
        : "Salvando… ";
  clearPhraseCheck();
  notice("form-error", "");
  notice("form-success", "");
  let added = false;
  try {
    values.set("question", question);
    values.set("answer", answer);
    if (editing) {
      for (const name of ["deck_id", "reverse", "external_id"])
        values.delete(name);
      values.set("expected_revision", editing.revision);
      if (editing.source?.anchor) values.delete("source_anchor");
      const linkingSelection = !editing.source?.anchor && story?.anchor;
      if ((!clipping || retainingClip) && !linkingSelection) {
        values.delete("source_audio_id");
        values.delete("source_anchor");
      }
      await request(`/notes/${editing.id}/edit-upload`, {
        method: "POST",
        body: values,
        timeout: 60000,
      });
      $("phrase-dialog").close();
      window.dispatchEvent(new Event("mnemo:notes-changed"));
      toast("Card atualizado.");
      await loadDashboard({ quiet: true });
      return;
    }
    const created = await request("/phrases/upload", {
      method: "POST",
      body: values,
      timeout: 60000,
    });
    for (const id of ["phrase-question", "phrase-answer", "phrase-explanation"])
      $(id).value = "";
    clearPhraseCheck();
    clearEditorAudio();
    added = true;
    if (story) {
      try {
        localStorage.setItem(
          `mnemo.story-card.deck.${state.learner}`,
          values.get("deck_id"),
        );
      } catch {}
      $("phrase-dialog").close();
      window.dispatchEvent(
        new CustomEvent("mnemo:story-card-created", { detail: created }),
      );
      return;
    }
    await loadDashboard();
    const chosenDeck = values.get("deck_id");
    if (
      [...$("phrase-deck").options].some(
        (option) => option.value === chosenDeck,
      )
    )
      $("phrase-deck").value = chosenDeck;
    notice(
      "form-success",
      created.note.reverse_enabled
        ? "2 cards adicionados: original e reverso."
        : "Frase adicionada.",
    );
  } catch (error) {
    if (error.code === "duplicate_phrase") showPhraseDuplicate();
    else notice("form-error", error.message);
  } finally {
    phraseSaving = false;
    $("phrase-fields").disabled = false;
    $("save-phrase").firstChild.textContent = phraseEditingNote
      ? "Salvar alterações "
      : "Adicionar frase ";
    syncPhraseSaveButton();
    if (added && $("phrase-dialog").open) $("phrase-question").focus();
  }
});
$("examples-button").addEventListener("click", async () => {
  $("examples-button").disabled = true;
  try {
    await request(`/examples${deckFilter()}`, { method: "POST" });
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
    state.deckId = localStorage.getItem(`mnemo.deck.${state.learner}`) || "";
  } catch {
    state.deckId = "";
  }
  try {
    localStorage.setItem("mnemo.learner", state.learner);
  } catch {
    /* The current tab still works. */
  }
  $("profile-dialog").close();
  state.data = null;
  state.libraryToken++;
  state.libraryItems = [];
  state.libraryCursor = null;
  $("load-more").hidden = true;
  $("phrase-list").replaceChildren();
  $("empty-state").hidden = true;
  for (const id of [
    "pending-count",
    "phrase-count",
    "card-count",
    "word-count",
  ])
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
function updateFocusButtons() {
  const text = document.body.classList.contains("focus")
    ? "Sair do modo foco"
    : "Entrar no modo foco";
  for (const id of ["focus-button", "completion-focus-button"])
    $(id).querySelector("span").textContent = text;
}
for (const id of ["focus-button", "completion-focus-button"]) {
  $(id).addEventListener("click", () => {
    document.body.classList.toggle("focus");
    updateFocusButtons();
  });
}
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

$("deck-select").addEventListener("change", () => {
  state.deckId = $("deck-select").value;
  try {
    localStorage.setItem(`mnemo.deck.${state.learner}`, state.deckId);
  } catch {}
  loadDashboard({ quiet: true });
});
$("delete-deck-button").addEventListener("click", async () => {
  const deck = state.data?.decks.find((item) => item.id === state.deckId);
  if (state.deletingDeck || !deck?.can_delete) return;
  if (
    !confirm(
      `Excluir o baralho “${deck.name}”, seus sub-baralhos e TODAS as frases e históricos contidos neles? Um backup completo será criado antes.`,
    )
  )
    return;
  state.deletingDeck = true;
  for (const id of [
    "delete-deck-button",
    "deck-select",
    "profile-button",
    "new-deck-button",
    "start-button",
  ])
    $(id).disabled = true;
  let failure;
  try {
    await request(`/decks/${deck.id}`, {
      method: "DELETE",
      body: { confirm: true },
      timeout: 300000,
    });
    state.deckId = "";
    try {
      localStorage.removeItem(`mnemo.deck.${state.learner}`);
    } catch {}
    toast("Baralho excluído. Um backup foi criado antes da exclusão.");
  } catch (error) {
    failure = error.message;
  } finally {
    state.deletingDeck = false;
    for (const id of ["deck-select", "profile-button", "new-deck-button"])
      $(id).disabled = false;
    await loadDashboard({ quiet: true });
    if (failure) notice("dashboard-error", failure);
  }
});
$("new-deck-button").addEventListener("click", () => {
  notice("deck-error", "");
  $("deck-dialog").showModal();
});
$("deck-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = $("deck-name").value.trim();
  if (!name || $("save-deck").disabled) return;
  $("save-deck").disabled = true;
  notice("deck-error", "");
  try {
    const deck = await request("/decks", { method: "POST", body: { name } });
    state.deckId = deck.id;
    try {
      localStorage.setItem(`mnemo.deck.${state.learner}`, deck.id);
    } catch {}
    $("deck-dialog").close();
    $("deck-form").reset();
    await loadDashboard({ quiet: true });
  } catch (error) {
    notice(
      "deck-error",
      error.status === 409
        ? "Já existe um baralho com esse nome."
        : error.message,
    );
  } finally {
    $("save-deck").disabled = false;
  }
});
$("phrase-current-audio").addEventListener("play", () => {
  stopClipPreview();
  $("audio-preview").pause();
});
clipPlayer.addEventListener("play", () => {
  $("phrase-current-audio").pause();
  $("audio-preview").pause();
});
let editorAudioUrl;
function clearEditorAudio() {
  $("audio-preview").pause();
  $("audio-preview").removeAttribute("src");
  $("audio-preview").load();
  if (editorAudioUrl) URL.revokeObjectURL(editorAudioUrl);
  editorAudioUrl = null;
  $("audio-preview").hidden = true;
  $("remove-audio").hidden = true;
  $("phrase-audio").value = "";
  speechUi.uploadChanged();
}
$("phrase-audio").addEventListener("change", () => {
  const file = $("phrase-audio").files[0];
  $("audio-preview").pause();
  if (editorAudioUrl) URL.revokeObjectURL(editorAudioUrl);
  if (!file) {
    clearEditorAudio();
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    notice("form-error", "O áudio deve ter no máximo 10 MB.");
    clearEditorAudio();
    return;
  }
  notice("form-error", "");
  editorAudioUrl = URL.createObjectURL(file);
  $("audio-preview").src = editorAudioUrl;
  $("audio-preview").hidden = false;
  $("remove-audio").hidden = false;
});
$("remove-audio").addEventListener("click", clearEditorAudio);
$("phrase-dialog").addEventListener("close", () => $("audio-preview").pause());
$("phrase-form").addEventListener("reset", clearEditorAudio);
window.addEventListener("pagehide", stopAudio);

speechUi.init({
  request,
  decks: () => state.data?.decks || [],
  deck: () => state.deckId,
  learner: () => state.learner,
  refresh: loadDashboard,
  toast,
});
$("phrase-dialog").addEventListener("cancel", (event) => {
  if (phraseSaving) event.preventDefault();
});
document.body.classList.toggle("library-page", isLibraryPage);
document.body.classList.toggle("statistics-page", isStatisticsPage);
for (const link of document.querySelectorAll(".primary-nav a")) {
  if (new URL(link.href).pathname === location.pathname)
    link.setAttribute("aria-current", "page");
}
if (isPlaylistPage) {
  $("playlist-deck-filter").append(document.querySelector(".deck-toolbar"));
}
if (isStatisticsPage) {
  $("statistics-deck-filter").append(document.querySelector(".deck-toolbar"));
}
if (isLibraryPage) {
  $("library-actions").append(
    document.querySelector(".deck-toolbar"),
    $("add-button"),
  );
}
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
    loadDashboard({ quiet: true, refreshLibrary: false });
}, 30000);
