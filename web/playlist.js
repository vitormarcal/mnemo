"use strict";

(() => {
  if (!isPlaylistPage) return;
  const audio = $("playlist-audio");
  let completedOnly = false;
  const sortModes = [
    "manual",
    "newest",
    "oldest",
    "most_played",
    "least_played",
    "unheard",
  ];
  let sortMode = "manual";
  const sortKey = () => `mnemo.playlist.sort.${source}.${state.learner}`;
  function updateSortUI() {
    $("playlist-sort").value = sortMode;
    $("playlist-sort-help").textContent = [
      "most_played",
      "least_played",
    ].includes(sortMode)
      ? "Somente áudios já iniciados e abaixo da meta. Desempate pelo tempo ouvido."
      : sortMode === "unheard"
        ? "Somente áudios sem nenhuma escuta, nem parcial."
        : sortMode === "manual"
          ? "Arraste as faixas para reorganizar."
          : "Ordenação pela data de cadastro. Concluídos continuam em sua seção.";
  }
  let transcriptKey = null,
    transcriptOpen = false;
  let storyDeepLink = new URLSearchParams(location.search).get("audio");
  let source = "cards";
  try {
    if (localStorage.getItem("mnemo.playlist.source") === "library")
      source = "library";
  } catch {}
  if (storyDeepLink) source = "library";
  function goalKey() {
    return source === "library"
      ? "mnemo.audio-library.goal"
      : "mnemo.playlist.goal";
  }
  function readGoal() {
    try {
      const value = Number(localStorage.getItem(goalKey()));
      return Number.isSafeInteger(value) && value > 0 ? value : 10;
    } catch {
      return 10;
    }
  }

  function gapKey() {
    return source === "library"
      ? "mnemo.audio-library.gap"
      : "mnemo.playlist.gap";
  }
  function readGap() {
    try {
      const value = Number(localStorage.getItem(gapKey()));
      return [0, 2, 5, 10].includes(value) ? value : 0;
    } catch {
      return 0;
    }
  }
  let gapSeconds = readGap(),
    pendingNext = null,
    queuedNext = null,
    gapTimer = null,
    gapTicker = null,
    gapEpoch = 0;
  $("playlist-gap").value = String(gapSeconds);
  function cancelGap() {
    const target = pendingNext;
    gapEpoch++;
    clearTimeout(gapTimer);
    clearInterval(gapTicker);
    gapTimer = null;
    gapTicker = null;
    pendingNext = null;
    queuedNext = null;
    if (target) notice("playlist-playback-status", "");
    return target;
  }
  function pausePlayback() {
    if (pendingNext) {
      const target = cancelGap();
      queuedNext = target;
      notice(
        "playlist-playback-status",
        "Reprodução pausada. Reproduza para continuar com o próximo áudio.",
      );
      updatePlayer();
    } else audio.pause();
  }
  function matchesSort(track) {
    const heard = track.plays > 0 || track.listened > 0;
    if (["most_played", "least_played"].includes(sortMode))
      return heard && track.plays < goal;
    if (sortMode === "unheard") return !heard;
    return true;
  }
  function queueTracks() {
    return tracks
      .slice(0, visibleCount)
      .filter(matchesSort)
      .filter((t) => (completedOnly ? t.plays >= goal : t.plays < goal));
  }
  function isQueued(track) {
    return queueTracks().some(
      (t) => t.note_id === track.note_id && t.version === track.version,
    );
  }
  function stopQueue() {
    cancelGap();
    audio.pause();
    updatePlayer();
    notice(
      "playlist-playback-status",
      nextOffset !== null
        ? "Fim dos áudios carregados. Use Carregar mais para continuar."
        : "Fim da playlist.",
    );
  }
  async function automaticNext(track, autoplay = true) {
    if (!autoplay || gapSeconds === 0) {
      await choose(track, autoplay);
      return;
    }
    cancelGap();
    pendingNext = track;
    const epoch = gapEpoch,
      deadline = performance.now() + gapSeconds * 1000;
    let lastSecond = null;
    const countdown = () => {
      const seconds = Math.max(
        1,
        Math.ceil((deadline - performance.now()) / 1000),
      );
      if (seconds !== lastSecond) {
        lastSecond = seconds;
        notice(
          "playlist-playback-status",
          `Próximo áudio em ${seconds} s. Seu tempo para repetir em voz alta.`,
        );
      }
    };
    countdown();
    updatePlayer();
    gapTicker = setInterval(countdown, 200);
    gapTimer = setTimeout(() => {
      if (epoch !== gapEpoch || !pendingNext) return;
      const next = pendingNext;
      cancelGap();
      if (!isQueued(next)) {
        updatePlayer();
        notice(
          "playlist-playback-status",
          "A próxima faixa não está mais carregada. Escolha outro áudio para continuar.",
        );
        return;
      }
      choose(next, true);
    }, gapSeconds * 1000);
  }
  const iconPaths = {
    play: '<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
    pause:
      '<rect x="7" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>',
    previous: '<path d="M6 5v14m13-14L8 12l11 7z"/>',
    next: '<path d="M18 5v14M5 5l11 7-11 7z"/>',
    shuffle:
      '<path d="M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c2 0 4-3 5-6s4-6 7-6h3m-4-4 4 4-4 4"/>',
    backward:
      '<path d="M4 9a9 9 0 1 0 3-5M4 3v6h6"/><text x="12" y="16" text-anchor="middle" font-size="10" fill="currentColor" stroke="none">5</text>',
    forward:
      '<path d="M20 9a9 9 0 1 1-3-5m3-1v6h-6"/><text x="12" y="16" text-anchor="middle" font-size="10" fill="currentColor" stroke="none">5</text>',
    repeat:
      '<path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/>',
    volume:
      '<path d="M11 5 6 9H3v6h3l5 4zm4 3a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
    headphones:
      '<path d="M3 14v-3a9 9 0 0 1 18 0v3M3 13h4v8H5a2 2 0 0 1-2-2zm18 0h-4v8h2a2 2 0 0 0 2-2z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
    list: '<path d="M3 5h13M3 10h10M3 15h7m8-7v11m0-8 3-1v8"/><ellipse cx="15" cy="19" rx="3" ry="2"/><ellipse cx="20" cy="18" rx="2" ry="2"/>',
    grip: '<circle cx="9" cy="5" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="19" r="1"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff:
      '<path d="m3 3 18 18M10 5c7-1 12 7 12 7a20 20 0 0 1-4 4M6 6a20 20 0 0 0-4 6s4 7 10 7a12 12 0 0 0 5-1m-7-8a3 3 0 0 0 4 4"/>',
    check:
      '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="m7 12 3 3 7-7" stroke="white" stroke-width="2"/>',
    restart: '<path d="M3 10a9 9 0 1 1 1 8M3 3v7h7"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = iconPaths[name];
    return svg;
  }
  for (const name of [
    "shuffle",
    "backward",
    "previous",
    "play",
    "next",
    "forward",
  ])
    $("playlist-" + name).replaceChildren(icon(name));
  function shortcutHint(text) {
    const hint = element("kbd", "playlist-shortcut", text);
    hint.setAttribute("aria-hidden", "true");
    return hint;
  }
  for (const [name, shortcut, title, hint] of [
    ["play", "Space", "Reproduzir / pausar (Espaço)", "Espaço"],
    ["backward", "ArrowLeft", "Voltar 5 segundos (←)", "←"],
    ["forward", "ArrowRight", "Avançar 5 segundos (→)", "→"],
    ["previous", "Shift+ArrowLeft", "Faixa anterior (Shift + ←)", null],
    ["next", "Shift+ArrowRight", "Próxima faixa (Shift + →)", null],
  ]) {
    const button = $("playlist-" + name);
    button.setAttribute("aria-keyshortcuts", shortcut);
    button.title = title;
    if (hint) button.append(shortcutHint(hint));
  }
  for (const [index, name] of ["list", "clock", "headphones"].entries())
    document
      .querySelectorAll(".playlist-metrics > div > span")
      [index].prepend(icon(name));
  document
    .querySelector(".playlist-volume label")
    .replaceChildren(icon("volume"));
  const repeat = $("playlist-repeat");
  const repeatToggle = element("button", "playlist-repeat-toggle");
  repeatToggle.type = "button";
  repeatToggle.append(icon("repeat"));
  repeatToggle.setAttribute("aria-label", "Repetição: desligada");
  repeatToggle.setAttribute("aria-pressed", "false");
  document.querySelector(".playlist-repeat-label").hidden = true;
  document.querySelector(".playlist-controls").append(repeatToggle);
  const modes = ["off", "all", "one"],
    modeLabels = ["desligada", "playlist", "faixa"];
  repeatToggle.addEventListener("click", () => {
    const index = (modes.indexOf(repeat.value) + 1) % modes.length;
    repeat.value = modes[index];
    repeatToggle.setAttribute("aria-pressed", String(index !== 0));
    repeatToggle.setAttribute("aria-label", `Repetição: ${modeLabels[index]}`);
    repeatToggle.title = `Repetição: ${modeLabels[index]}`;
    const badge = repeatToggle.querySelector(".playlist-repeat-one");
    badge?.remove();
    if (index === 2)
      repeatToggle.append(element("span", "playlist-repeat-one", "1"));
  });
  repeatToggle.title = "Repetição: desligada";
  $("playlist-volume").setAttribute("aria-label", "Volume");
  const instructions = element(
    "p",
    "playlist-sr-only",
    "Arraste a alça para reordenar. No teclado, pressione Espaço, use as setas e pressione Espaço para salvar. Escape cancela.",
  );
  instructions.id = "playlist-drag-instructions";
  const dragStatus = element("p", "playlist-sr-only");
  dragStatus.setAttribute("role", "status");
  $("playlist-tracks").before(instructions, dragStatus);
  let activeDrag = null;
  const shufflePlayed = new Set();
  async function commitMove(row, track, token) {
    const rows = [...row.parentElement.children];
    const position = rows.indexOf(row);
    const neighbor = rows[position + 1] || rows[position - 1];
    const newOrder = tracks
      .map((t) => t.note_id)
      .filter((id) => id !== track.note_id);
    const destination = neighbor
      ? newOrder.indexOf(neighbor.dataset.noteId) + (rows[position + 1] ? 0 : 1)
      : tracks.findIndex((t) => t.note_id === track.note_id);
    newOrder.splice(destination, 0, track.note_id);
    if (
      token !== generation ||
      newOrder.every((id, i) => tracks[i]?.note_id === id)
    ) {
      render();
      return;
    }
    editing = true;
    const scope = { ...context };
    const index = rows.indexOf(row);
    const next = rows[index + 1],
      previous = rows[index - 1];
    $("playlist-tracks").setAttribute("aria-busy", "true");
    try {
      await queueRequest(scope, "", {
        global: true,
        method: "PATCH",
        body: {
          action: "move",
          note_id: track.note_id,
          deck_id: scope.deckId || null,
          ...(next
            ? { before_note_id: next.dataset.noteId }
            : { after_note_id: previous.dataset.noteId }),
        },
      });
      if (token !== generation) return;
      const byId = new Map(tracks.map((t) => [t.note_id, t]));
      tracks = newOrder.map((id) => byId.get(id));
      dragStatus.textContent = `${track.question}: posição ${index + 1}. Ordem salva.`;
    } catch (error) {
      if (token === generation)
        notice(
          "playlist-error",
          `Não foi possível salvar a ordem. ${error.message}`,
        );
    } finally {
      editing = false;
      if (token === generation) {
        $("playlist-tracks").setAttribute("aria-busy", "false");
        render();
        $("playlist-page")
          .querySelector(
            `[data-note-id="${CSS.escape(track.note_id)}"] .playlist-drag-handle`,
          )
          ?.focus({ preventScroll: true });
      }
    }
  }
  function dragHandle(row, track) {
    const handle = element("button", "playlist-drag-handle");
    handle.type = "button";
    handle.append(icon("grip"));
    handle.setAttribute("aria-label", `Reordenar: ${track.question}`);
    handle.setAttribute("aria-describedby", instructions.id);
    handle.title = "Arraste para reordenar";
    handle.disabled = editing;
    let pointer = null,
      listeners;
    handle.setAttribute("aria-pressed", "false");
    function focusHandle() {
      $("playlist-page")
        .querySelector(
          `[data-note-id="${CSS.escape(track.note_id)}"] .playlist-drag-handle`,
        )
        ?.focus({ preventScroll: true });
    }
    function finish(cancel = false) {
      if (!activeDrag || activeDrag.row !== row) return;
      const token = activeDrag.token;
      activeDrag = null;
      row.classList.remove("dragging");
      handle.setAttribute("aria-pressed", "false");
      if (cancel || token !== generation) {
        render();
        if (token === generation) focusHandle();
      } else commitMove(row, track, token);
    }
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || editing || loading || activeDrag) return;
      pointer = {
        x: event.clientX,
        y: event.clientY,
        id: event.pointerId,
        token: generation,
        lastY: event.clientY,
      };
      listeners = new AbortController();
      document.addEventListener("pointermove", movePointer, {
        signal: listeners.signal,
      });
      document.addEventListener(
        "pointerup",
        () => {
          pointer = null;
          listeners.abort();
          finish();
        },
        { signal: listeners.signal },
      );
      document.addEventListener(
        "pointercancel",
        () => {
          pointer = null;
          listeners.abort();
          finish(true);
        },
        { signal: listeners.signal },
      );
      handle.setPointerCapture(event.pointerId);
    });
    function movePointer(event) {
      if (!pointer || pointer.id !== event.pointerId) return;
      if (pointer.token !== generation || !row.isConnected) {
        listeners.abort();
        pointer = null;
        return;
      }
      if (!activeDrag) {
        if (
          Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 5
        )
          return;
        activeDrag = { row, token: generation };
        row.classList.add("dragging");
        handle.setAttribute("aria-pressed", "true");
      }
      const target = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest(".playlist-track");
      if (
        target &&
        target !== row &&
        target.parentElement === row.parentElement
      ) {
        const bounds = target.getBoundingClientRect();
        row.parentElement.insertBefore(
          row,
          event.clientY < bounds.top + bounds.height / 2
            ? target
            : target.nextSibling,
        );
      }
      const direction = event.clientY - pointer.lastY;
      pointer.lastY = event.clientY;
      if (event.clientY < 80 && direction < 0) window.scrollBy(0, -18);
      else if (event.clientY > innerHeight - 80 && direction > 0)
        window.scrollBy(0, 18);
    }
    handle.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && activeDrag?.row === row) {
        event.preventDefault();
        finish(true);
        return;
      }
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        if (activeDrag?.row === row) finish();
        else if (!editing && !loading && !activeDrag) {
          activeDrag = { row, token: generation };
          row.classList.add("dragging");
          handle.setAttribute("aria-pressed", "true");
          dragStatus.textContent =
            "Faixa selecionada. Use as setas para mover.";
        }
      }
      if (
        activeDrag?.row === row &&
        ["ArrowUp", "ArrowDown"].includes(event.key)
      ) {
        event.preventDefault();
        const sibling =
          event.key === "ArrowUp"
            ? row.previousElementSibling
            : row.nextElementSibling;
        if (sibling)
          row.parentElement.insertBefore(
            row,
            event.key === "ArrowUp" ? sibling : sibling.nextSibling,
          );
        dragStatus.textContent = `Posição ${[...row.parentElement.children].indexOf(row) + 1}.`;
      }
    });
    return handle;
  }

  let context = null,
    controller,
    generation = 0;
  let tracks = [],
    nextOffset = null,
    selected = null,
    objectUrl = null;
  let total = 0,
    listened = 0,
    shuffle = false,
    loading = false,
    syncing = false;
  let goal = 10,
    pending = [],
    lastTime = 0,
    lastWall = 0,
    unsaved = 0,
    coverage = [];
  let downloadController;
  let playGeneration = 0,
    visibleCount = 10,
    editing = false;
  const eventPrefix = "mnemo.playlist.event.";
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key.startsWith(eventPrefix)) continue;
      try {
        const event = JSON.parse(localStorage.getItem(key));
        if (
          event?.body?.event_id &&
          typeof event.scope?.learner === "string" &&
          typeof event.note_id === "string"
        )
          pending.push(event);
      } catch {
        /* A damaged local entry must not block playback. */
      }
    }
    goal = readGoal();
  } catch {
    pending = [];
  }
  $("playlist-goal").value = String(goal);
  const clock = (value) => {
    const seconds = Math.max(0, Math.floor(Number(value) || 0));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  };
  const durationLabel = (seconds) =>
    seconds < 60
      ? `${Math.round(seconds)} s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)} min`
        : `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
  const api = (scope, path = "") =>
    `/learners/${encodeURIComponent(scope.learner)}/${scope.source === "library" ? "audio-library" : "playlist"}${path}`;
  function queueRequest(scope, path = "", options = {}) {
    let body = options.body;
    if (scope.source === "library" && body && !(body instanceof FormData)) {
      body = { ...body };
      delete body.deck_id;
      for (const [oldKey, newKey] of [
        ["note_id", "audio_id"],
        ["before_note_id", "before_audio_id"],
        ["after_note_id", "after_audio_id"],
        ["exclude_note_ids", "exclude_audio_ids"],
      ]) {
        if (Object.hasOwn(body, oldKey)) {
          body[newKey] = body[oldKey];
          delete body[oldKey];
        }
      }
    }
    return request(api(scope, path), { ...options, body, global: true }).catch(
      (error) => {
        if (scope.source === "library" && error.status === 404)
          throw new RequestError(
            "Este áudio não está mais disponível neste perfil.",
            404,
            error.code,
          );
        if (scope.source === "library" && error.status === 413)
          throw new RequestError(
            "Cada áudio deve ter no máximo 100 MB.",
            413,
            error.code,
          );
        throw error;
      },
    );
  }
  function normalizePage(scope, data) {
    if (scope.source !== "library") return data;
    return {
      ...data,
      resume_note_id: data.resume_audio_id,
      items: data.items.map((t) => ({
        ...t,
        note_id: t.id,
        question: t.title,
        answer: t.description,
      })),
    };
  }
  const savePending = () => {
    try {
      for (const event of pending)
        localStorage.setItem(
          eventPrefix + event.body.event_id,
          JSON.stringify(event),
        );
    } catch {
      notice(
        "playlist-save-error",
        "Não foi possível guardar a escuta neste navegador. Mantenha a página aberta até sincronizar.",
      );
    }
  };
  let syncFailures = 0,
    syncRetryAt = 0;
  async function sync() {
    if (syncing || !pending.length || Date.now() < syncRetryAt) return;
    syncing = true;
    try {
      while (pending.length) {
        const event = pending[0];
        try {
          await queueRequest(event.scope, `/${event.note_id}/progress`, {
            method: "POST",
            global: true,
            body: event.body,
          });
        } catch (error) {
          if ([404, 409, 422].includes(error.status)) {
            pending.shift();
            try {
              localStorage.removeItem(eventPrefix + event.body.event_id);
            } catch {}
            savePending();
            notice(
              "playlist-save-error",
              "Uma faixa foi alterada ou removida. Atualize a playlist para continuar com o áudio atual.",
            );
            continue;
          }
          syncFailures++;
          syncRetryAt =
            Date.now() +
            Math.min(300000, 30000 * 2 ** Math.min(syncFailures - 1, 4));
          notice(
            "playlist-save-error",
            "Escuta guardada neste navegador. Vamos tentar sincronizar novamente quando houver conexão.",
          );
          return;
        }
        syncFailures = 0;
        syncRetryAt = 0;
        pending.shift();
        try {
          localStorage.removeItem(eventPrefix + event.body.event_id);
        } catch {}
        savePending();
      }
      notice("playlist-save-error", "");
    } finally {
      syncing = false;
    }
  }
  function metrics() {
    $("playlist-total").textContent = total;
    $("playlist-listened").textContent = durationLabel(listened);
  }
  function record(completed = false) {
    if (!selected || !context || (!unsaved && !completed && !audio.src)) return;
    if (
      !unsaved &&
      !completed &&
      Math.max(0, Number(audio.currentTime) || 0) === selected.position
    )
      return;
    while (unsaved > 60) {
      pending.push({
        scope: { ...context },
        note_id: selected.note_id,
        body: {
          version: selected.version,
          event_id: crypto.randomUUID(),
          position: Math.max(0, Number(audio.currentTime) || 0),
          listened: 60,
          completed: false,
          duration: null,
        },
      });
      unsaved -= 60;
    }
    const seconds = unsaved;
    const body = {
      version: selected.version,
      event_id: crypto.randomUUID(),
      position: completed ? 0 : Math.max(0, Number(audio.currentTime) || 0),
      listened: seconds,
      completed,
      duration:
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : null,
    };
    pending.push({ scope: { ...context }, note_id: selected.note_id, body });
    unsaved -= seconds;
    selected.position = body.position;
    if (completed) {
      selected.plays++;
      if (selected.plays === goal)
        $("playlist-goal-status").textContent =
          `${selected.question} atingiu a meta de ${goal} escutas e foi para Concluídos.`;
      render();
    }
    savePending();
    sync();
  }
  function checkpoint() {
    lastTime = audio.currentTime || 0;
    lastWall = performance.now();
  }
  function account() {
    const current = audio.currentTime || 0,
      now = performance.now();
    const delta = current - lastTime;
    if (
      selected &&
      !audio.seeking &&
      delta > 0 &&
      delta <= (now - lastWall) / 1000 + 0.75
    ) {
      unsaved += delta;
      selected.listened += delta;
      listened += delta;
      const previous = coverage.at(-1);
      if (previous && previous[1] >= lastTime && previous[0] <= lastTime)
        previous[1] = Math.max(previous[1], current);
      else coverage.push([lastTime, current]);
      metrics();
    }
    lastTime = current;
    lastWall = now;
    $("playlist-current-time").textContent = clock(current);
    const finite = Number.isFinite(audio.duration) && audio.duration > 0;
    $("playlist-end-time").textContent = finite
      ? clock(audio.duration)
      : "0:00";
    $("playlist-seek").disabled = !finite;
    $("playlist-seek").max = finite ? audio.duration : 100;
    $("playlist-seek").value = current;
  }
  function covered() {
    let end = 0,
      sum = 0;
    for (const [start, stop] of coverage.sort((a, b) => a[0] - b[0])) {
      sum += Math.max(0, stop - Math.max(start, end));
      end = Math.max(end, stop);
    }
    return sum;
  }
  async function playTranscriptClip(clip) {
    if (!scopeIsLibrary() || !selected) return;
    const track = selected;
    window.getSelection()?.removeAllRanges();
    cancelGap();
    queuedNext = null;
    audio.pause();
    if (!audio.getAttribute("src") || audio.readyState < 1) {
      await choose(track, true, false, clip.start);
      return;
    }
    const token = playGeneration;
    audio.currentTime = clip.start;
    checkpoint();
    notice(
      "playlist-playback-status",
      "Reproduzindo a partir do trecho do card.",
    );
    try {
      await audio.play();
    } catch {
      if (token === playGeneration)
        notice("playlist-error", "Toque em Reproduzir para ouvir o trecho.");
    }
  }
  function release() {
    cancelGap();
    playGeneration++;
    downloadController?.abort();
    downloadController = null;
    audio.onloadedmetadata = null;
    audio.pause();
    record();
    audio.removeAttribute("src");
    audio.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    unsaved = 0;
    coverage = [];
    checkpoint();
  }
  let sceneKey = null,
    sceneUrl = null;
  async function updateScene(image) {
    const key = image
      ? `${context.learner}:${selected.note_id}:${image}`
      : null;
    if (sceneKey === key) return;
    sceneKey = key;
    if (sceneUrl) URL.revokeObjectURL(sceneUrl);
    sceneUrl = null;
    const cover = $("audio-library-cover");
    const open = $("audio-library-image-open");
    cover.removeAttribute("src");
    open.disabled = true;
    $("audio-library-scene").hidden = !image;
    $("audio-library-image-status").textContent = "";
    if (!image) return;
    if (!image.startsWith("visual-library:")) {
      cover.src = image;
      open.disabled = false;
      return;
    }
    $("audio-library-image-status").textContent = "Carregando imagem…";
    try {
      const blob = await request(api(context, `/${selected.note_id}/image`), {
        raw: true,
        global: true,
      });
      if (sceneKey !== key) return;
      sceneUrl = URL.createObjectURL(blob);
      cover.src = sceneUrl;
      open.disabled = false;
      $("audio-library-image-status").textContent = "";
    } catch {
      if (sceneKey !== key) return;
      $("audio-library-image-status").textContent =
        "Imagem indisponível. Tente carregar novamente.";
    }
  }
  $("audio-library-image-retry").addEventListener("click", () => {
    sceneKey = null;
    updateScene(scopeIsLibrary() ? selected?.image : "");
  });
  $("audio-library-image-open").addEventListener("click", () => {
    $("audio-library-image-full").src = $("audio-library-cover").src;
    $("audio-library-image-zoom").setAttribute("aria-pressed", "false");
    $("audio-library-image-zoom").setAttribute(
      "aria-label",
      "Ver imagem em tamanho original",
    );
    $("audio-library-image-dialog").showModal();
  });
  $("audio-library-image-close").addEventListener("click", () =>
    $("audio-library-image-dialog").close(),
  );
  $("audio-library-image-zoom").addEventListener("click", () => {
    const button = $("audio-library-image-zoom");
    const zoomed = button.getAttribute("aria-pressed") !== "true";
    button.setAttribute("aria-pressed", String(zoomed));
    button.setAttribute(
      "aria-label",
      zoomed ? "Ajustar imagem à tela" : "Ver imagem em tamanho original",
    );
  });
  let annotationKey = null,
    transcriptAnnotations = [],
    annotationRevision = 0,
    annotationRequest = 0,
    annotationInFlight = null,
    annotationRefreshAt = 0;
  let renderedTranscriptText = null,
    renderedAnnotationRevision = -1,
    selectedAnnotation = null;
  async function ensureTranscriptAnnotations(force = false) {
    const key =
      scopeIsLibrary() && selected
        ? `${context.learner}:${selected.note_id}:${selected.transcript_version}`
        : null;
    if (key && annotationInFlight?.key === key) return;
    if (!force && annotationKey === key) return;
    const changed = annotationKey !== key;
    annotationKey = key;
    const requestId = ++annotationRequest;
    if (changed) {
      transcriptAnnotations = [];
      annotationRevision++;
    }
    if (!key) return;
    annotationInFlight = { key, requestId };
    annotationRefreshAt = Date.now() + 30000;
    try {
      const data = await request(
        api(context, `/${selected.note_id}/annotations`),
        { global: true, signal: controller.signal },
      );
      if (requestId !== annotationRequest || key !== annotationKey) return;
      if (JSON.stringify(data) === JSON.stringify(transcriptAnnotations))
        return;
      transcriptAnnotations = data;
      annotationRevision++;
      renderTranscriptAnnotations(selected.transcript || "");
    } catch {
      /* The transcript remains readable when annotations cannot load. */
    } finally {
      if (annotationInFlight?.requestId === requestId)
        annotationInFlight = null;
    }
  }
  let transcriptTimedMarks = [],
    transcriptHighlightTimer = null;
  function updateTranscriptPlaybackHighlight() {
    clearTimeout(transcriptHighlightTimer);
    transcriptHighlightTimer = null;
    const playing =
      scopeIsLibrary() &&
      transcriptOpen &&
      !audio.paused &&
      !audio.ended &&
      Boolean(audio.getAttribute("src"));
    const current = audio.currentTime;
    let nextBoundary = Infinity;
    for (const item of transcriptTimedMarks) {
      const applicable = playing && item.key === annotationKey;
      const active =
        applicable &&
        item.clips.some((clip) => current >= clip.start && current < clip.end);
      item.element.classList.toggle("is-playing", active);
      if (active) item.element.setAttribute("aria-current", "true");
      else item.element.removeAttribute("aria-current");
      if (applicable) {
        for (const clip of item.clips)
          for (const boundary of [clip.start, clip.end])
            if (boundary > current)
              nextBoundary = Math.min(nextBoundary, boundary);
      }
    }
    if (playing && audio.readyState >= 3 && Number.isFinite(nextBoundary)) {
      transcriptHighlightTimer = setTimeout(
        updateTranscriptPlaybackHighlight,
        Math.max(16, ((nextBoundary - current) / audio.playbackRate) * 1000),
      );
    }
  }
  for (const event of [
    "timeupdate",
    "playing",
    "pause",
    "seeked",
    "ratechange",
    "emptied",
    "ended",
  ])
    audio.addEventListener(event, updateTranscriptPlaybackHighlight);
  function renderTranscriptAnnotations(text) {
    const container = $("playlist-transcript-text");
    if (
      renderedTranscriptText === text &&
      renderedAnnotationRevision === annotationRevision
    )
      return;
    const selection = window.getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      container.contains(selection.anchorNode)
    )
      return;
    renderedTranscriptText = text;
    renderedAnnotationRevision = annotationRevision;
    const chars = Array.from(text);
    const annotations = transcriptAnnotations.filter(
      (item) =>
        item.anchor.version === selected?.transcript_version &&
        item.anchor.start >= 0 &&
        item.anchor.end <= chars.length &&
        chars.slice(item.anchor.start, item.anchor.end).join("") ===
          item.anchor.text,
    );
    const boundaries = [
      ...new Set([
        0,
        chars.length,
        ...annotations.flatMap((item) => [item.anchor.start, item.anchor.end]),
      ]),
    ].sort((a, b) => a - b);
    const fragment = document.createDocumentFragment();
    transcriptTimedMarks = [];
    for (let index = 0; index < boundaries.length - 1; index++) {
      const start = boundaries[index],
        end = boundaries[index + 1];
      const text = chars.slice(start, end).join("");
      const matches = annotations
        .filter((item) => item.anchor.start <= start && item.anchor.end >= end)
        .sort(
          (a, b) =>
            a.anchor.end - a.anchor.start - (b.anchor.end - b.anchor.start),
        );
      if (!matches.length) {
        fragment.append(document.createTextNode(text));
        continue;
      }
      const item = matches.find((item) => item.clip) || matches[0];
      const mark = element("mark", "transcript-card-mark", text);
      mark.dataset.noteId = item.note_id;
      const clips = matches
        .filter((match) => match.clip)
        .map((match) => match.clip);
      if (clips.length)
        transcriptTimedMarks.push({ element: mark, clips, key: annotationKey });
      mark.title = item.clip
        ? "Já virou card · Toque para ouvir o trecho"
        : "Já virou card · Sem recorte de áudio";
      if (item.clip) {
        mark.setAttribute("role", "button");
        mark.tabIndex = 0;
        mark.setAttribute("aria-label", `Ouvir trecho: ${text}`);
        mark.addEventListener("click", () => {
          if (!window.getSelection()?.isCollapsed) return;
          playTranscriptClip(item.clip);
        });
        mark.addEventListener("keydown", (event) => {
          if (!["Enter", " "].includes(event.key)) return;
          event.preventDefault();
          playTranscriptClip(item.clip);
        });
      }
      fragment.append(mark);
    }
    container.replaceChildren(fragment);
    updateTranscriptPlaybackHighlight();
    $("transcript-card-hint").textContent = annotations.length
      ? "Ative a opção para ver os trechos com card. Toque em um trecho com tempo salvo para ouvir a partir dele."
      : "Selecione um trecho para criar um card.";
  }
  window.addEventListener("mnemo:notes-changed", () =>
    ensureTranscriptAnnotations(true),
  );
  window.addEventListener("focus", () => {
    if (Date.now() >= annotationRefreshAt) ensureTranscriptAnnotations(true);
  });
  $("transcript-play-selection").addEventListener("pointerdown", (event) =>
    event.preventDefault(),
  );
  $("transcript-play-selection").addEventListener("click", () => {
    if (selectedAnnotation?.clip) playTranscriptClip(selectedAnnotation.clip);
  });
  let selectedExcerpt = null,
    createdStoryCard = null,
    excerptCheckKey = null,
    excerptCheckTimer = null,
    existingExcerptNote = null,
    excerptChecking = false;
  function syncExcerptAction() {
    $("transcript-create-card").disabled =
      excerptChecking || Array.from(selectedExcerpt?.text || "").length > 2000;
    $("transcript-create-card").textContent = existingExcerptNote
      ? "Editar card"
      : "Criar card";
    $("transcript-selection-count").textContent = existingExcerptNote
      ? "Esta frase já tem um card."
      : excerptChecking
        ? "Verificando…"
        : Array.from(selectedExcerpt?.text || "").length > 2000
          ? "Selecione até 2.000 caracteres."
          : `${Array.from(selectedExcerpt?.text || "").length} caracteres`;
  }
  function captureExcerpt() {
    const text = $("playlist-transcript-text");
    const selection = window.getSelection();
    if ($("phrase-dialog").open) return;
    const valid =
      scopeIsLibrary() &&
      selected &&
      transcriptOpen &&
      selection &&
      selection.rangeCount &&
      !selection.isCollapsed &&
      text.contains(selection.anchorNode) &&
      text.contains(selection.focusNode);
    const raw = valid ? selection.toString() : "";
    const excerpt = raw.trim();
    let anchor = null;
    if (excerpt) {
      const range = selection.getRangeAt(0);
      const prefix = document.createRange();
      prefix.selectNodeContents(text);
      prefix.setEnd(range.startContainer, range.startOffset);
      const leading = raw.slice(0, raw.length - raw.trimStart().length);
      const start = Array.from(prefix.toString() + leading).length;
      anchor = {
        start,
        end: start + Array.from(excerpt).length,
        text: excerpt,
        version: selected.transcript_version,
      };
    }
    selectedExcerpt = excerpt
      ? {
          text: excerpt,
          audio_id: selected.note_id,
          title: selected.question,
          anchor,
        }
      : null;
    selectedAnnotation = anchor
      ? transcriptAnnotations
          .filter(
            (item) =>
              item.clip &&
              item.anchor.start <= anchor.start &&
              item.anchor.end >= anchor.end,
          )
          .sort(
            (a, b) =>
              a.anchor.end - a.anchor.start - (b.anchor.end - b.anchor.start),
          )[0]
      : null;
    $("transcript-play-selection").hidden = !selectedAnnotation;
    if (!excerpt && scopeIsLibrary())
      renderTranscriptAnnotations(selected?.transcript || "");
    const actions = $("transcript-card-actions");
    actions.hidden = !excerpt;
    $("transcript-create-card").disabled = Array.from(excerpt).length > 2000;
    const checkKey = selectedExcerpt
      ? JSON.stringify([context.learner, selected.note_id, anchor])
      : null;
    if (checkKey !== excerptCheckKey) {
      excerptCheckKey = checkKey;
      clearTimeout(excerptCheckTimer);
      excerptChecking = false;
      existingExcerptNote = anchor
        ? transcriptAnnotations.find(
            (item) =>
              item.anchor.version === anchor.version &&
              item.anchor.start === anchor.start &&
              item.anchor.end === anchor.end,
          )?.note_id || null
        : null;
      if (
        excerpt &&
        !existingExcerptNote &&
        Array.from(excerpt).length <= 2000
      ) {
        excerptChecking = true;
        const learner = context.learner;
        excerptCheckTimer = setTimeout(async () => {
          try {
            const result = await request(
              `/learners/${encodeURIComponent(learner)}/phrases/check`,
              { global: true, method: "POST", body: { question: excerpt } },
            );
            if (excerptCheckKey !== checkKey) return;
            existingExcerptNote = result.exists ? result.note_id : null;
          } catch {
            // Creation still performs the canonical duplicate check on save.
          } finally {
            if (excerptCheckKey === checkKey) {
              excerptChecking = false;
              syncExcerptAction();
            }
          }
        }, 250);
      }
    }
    syncExcerptAction();
    if (excerpt) {
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      actions.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - actions.getBoundingClientRect().width - 8))}px`;
      actions.style.top = `${Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - actions.getBoundingClientRect().height - 8))}px`;
    }
  }
  document.addEventListener("selectionchange", captureExcerpt);
  window.addEventListener("scroll", captureExcerpt, { passive: true });
  window.addEventListener("resize", captureExcerpt);
  $("transcript-create-card").addEventListener("pointerdown", (event) =>
    event.preventDefault(),
  );
  $("transcript-create-card").addEventListener("click", async () => {
    const excerpt = selectedExcerpt;
    if (
      !excerpt ||
      excerpt.audio_id !== selected?.note_id ||
      Array.from(excerpt.text).length > 2000
    )
      return;
    pausePlayback();
    $("transcript-card-actions").hidden = true;
    if (existingExcerptNote) {
      const selectionKey = excerptCheckKey;
      const learner = context.learner;
      const noteId = existingExcerptNote;
      try {
        const note = await request(
          `/learners/${encodeURIComponent(learner)}/notes/${encodeURIComponent(noteId)}`,
          { global: true },
        );
        if (
          context.learner !== learner ||
          excerptCheckKey !== selectionKey ||
          selected?.note_id !== excerpt.audio_id
        )
          return;
        openPhraseForEdit(note, {
          ...excerpt,
          position: audio.currentTime,
          duration: Number.isFinite(audio.duration)
            ? audio.duration
            : selected.duration,
          audioUrl: audio.getAttribute("src"),
        });
      } catch (error) {
        notice("playlist-playback-status", error.message);
      }
      return;
    }
    const previous = transcriptAnnotations
      .filter(
        (item) =>
          item.clip &&
          item.anchor.version === excerpt.anchor.version &&
          item.anchor.end <= excerpt.anchor.start,
      )
      .sort(
        (a, b) =>
          b.anchor.end - a.anchor.end || b.anchor.start - a.anchor.start,
      )[0];
    openPhraseFromStory({
      ...excerpt,
      position: previous?.clip.end ?? 0,
      duration: Number.isFinite(audio.duration)
        ? audio.duration
        : selected.duration,
      audioUrl: audio.getAttribute("src"),
    });
  });
  window.addEventListener("mnemo:story-card-created", (event) => {
    createdStoryCard = event.detail;
    const origin = event.detail.note.source;
    if (origin?.audio_id === selected?.note_id && origin.anchor) {
      transcriptAnnotations = transcriptAnnotations.filter(
        (item) => item.note_id !== event.detail.note.id,
      );
      transcriptAnnotations.push({
        note_id: event.detail.note.id,
        anchor: origin.anchor,
        clip: origin.clip || null,
      });
      annotationRevision++;
    }
    $("transcript-card-success").firstChild.textContent = event.detail.note
      .reverse_enabled
      ? "Cards original e reverso criados. "
      : "Card criado. ";
    $("transcript-card-success").hidden = false;
    selectedExcerpt = null;
    window.getSelection()?.removeAllRanges();
    renderTranscriptAnnotations(selected?.transcript || "");
    ensureTranscriptAnnotations(true);
  });
  $("transcript-view-card").addEventListener("click", async () => {
    if (!createdStoryCard) return;
    const learner = context.learner;
    const noteId = createdStoryCard.note.id;
    try {
      const note = await request(
        `/learners/${encodeURIComponent(learner)}/notes/${encodeURIComponent(noteId)}`,
        { global: true },
      );
      if (context.learner === learner) openPhraseForEdit(note);
    } catch (error) {
      notice("playlist-playback-status", error.message);
    }
  });
  function updateTranscript() {
    const key = selected
      ? `${context.learner}:${context.source}:${selected.note_id}`
      : null;
    if (key !== transcriptKey) {
      transcriptKey = key;
      transcriptOpen = false;
      selectedExcerpt = null;
      createdStoryCard = null;
      $("transcript-card-actions").hidden = true;
      $("transcript-card-success").hidden = true;
    }
    const text = key
      ? scopeIsLibrary()
        ? selected.transcript || ""
        : [selected.question, selected.answer].filter(Boolean).join("\n\n")
      : "";
    updateScene(scopeIsLibrary() ? selected?.image : "");
    $("playlist-transcript").hidden = !text.trim();
    ensureTranscriptAnnotations();
    renderTranscriptAnnotations(text);
    $("transcript-card-hint").hidden =
      !scopeIsLibrary() || !transcriptOpen || !text;
    $("transcript-card-toggle").hidden = $("transcript-card-hint").hidden;
    if (!transcriptOpen) $("transcript-card-actions").hidden = true;
    $("playlist-transcript-text").hidden = !transcriptOpen;
    $("playlist-transcript-toggle").setAttribute(
      "aria-expanded",
      String(transcriptOpen),
    );
    $("playlist-transcript-toggle").querySelector("span").textContent =
      transcriptOpen ? "Ocultar transcrição" : "Mostrar transcrição";
    const svg = $("playlist-transcript-toggle").querySelector("svg");
    svg.replaceChildren();
    const drawing = icon(transcriptOpen ? "eyeOff" : "eye");
    while (drawing.firstChild) svg.append(drawing.firstChild);
    updateTranscriptPlaybackHighlight();
  }
  $("transcript-show-cards").addEventListener("change", () => {
    $("playlist-transcript-text").classList.toggle(
      "show-card-marks",
      $("transcript-show-cards").checked,
    );
  });
  $("playlist-transcript-toggle").addEventListener("click", () => {
    transcriptOpen = !transcriptOpen;
    updateTranscript();
  });
  function updatePlayer() {
    updateTranscript();
    const playing = Boolean(pendingNext) || (!audio.paused && !audio.ended);
    $("playlist-play").replaceChildren(
      icon(playing ? "pause" : "play"),
      shortcutHint("Espaço"),
    );
    $("playlist-play").title = `${playing ? "Pausar" : "Reproduzir"} (Espaço)`;
    $("playlist-play").setAttribute(
      "aria-label",
      playing ? "Pausar" : "Reproduzir",
    );
    $("playlist-play").disabled = !tracks.length;
    if (!audio.getAttribute("src")) {
      $("playlist-current-time").textContent = clock(selected?.position || 0);
      $("playlist-end-time").textContent = clock(selected?.duration || 0);
    }
    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.playbackState = playing ? "playing" : "paused";
        navigator.mediaSession.metadata =
          selected && "MediaMetadata" in window
            ? new MediaMetadata({
                title: selected.question,
                artist: "Mnemo",
                album: selected.answer,
              })
            : null;
      } catch {
        /* Media controls are optional. */
      }
    }
    $("playlist-title").textContent = selected?.question || "Escolha uma faixa";
    $("playlist-subtitle").textContent =
      selected?.answer ||
      (scopeIsLibrary()
        ? "Sua biblioteca de áudios aparece abaixo."
        : "Os áudios dos seus cards aparecem abaixo.");
    for (const row of document.querySelectorAll(
      "#playlist-page .playlist-track",
    )) {
      const active = row.dataset.noteId === selected?.note_id;
      row.classList.toggle("active", active);
      const button = row.querySelector(".playlist-track-play");
      button.replaceChildren(icon(active && playing ? "pause" : "play"));
      button.setAttribute(
        "aria-label",
        `${active && playing ? "Pausar" : "Ouvir"}: ${row.dataset.question}`,
      );
    }
  }
  function render() {
    if (activeDrag) return;
    const list = $("playlist-tracks"),
      completedList = $("playlist-completed-tracks");
    list.replaceChildren();
    completedList.replaceChildren();
    const displayed = [
      ...tracks.filter((t) => t.plays < goal),
      ...tracks.filter((t) => t.plays >= goal),
    ]
      .slice(0, visibleCount)
      .filter(matchesSort);
    displayed.forEach((track) => {
      const row = element("li", "playlist-track");
      const completed = track.plays >= goal;
      row.classList.toggle("is-completed", completed);
      row.dataset.noteId = track.note_id;
      row.dataset.question = track.question;
      const play = element("button", "playlist-track-play");
      play.type = "button";
      play.addEventListener("click", () => {
        if (selected?.note_id === track.note_id && audio.src && !audio.ended)
          toggle();
        else {
          completedOnly = completed;
          choose(track, true);
        }
      });
      const info = element("div", "playlist-track-info");
      info.append(
        element("strong", "", track.question),
        element("span", "", track.answer),
      );
      const progress = element("div", "playlist-track-progress");
      const bars = element("div", "playlist-segments");
      bars.setAttribute("aria-hidden", "true");
      const segmentCount = Math.min(goal, 20);
      for (let i = 0; i < segmentCount; i++)
        bars.append(
          element(
            "span",
            track.plays / goal >= (i + 1) / segmentCount ? "filled" : "",
          ),
        );
      progress.append(
        bars,
        element(
          "small",
          "",
          completed
            ? `Escutas: ${track.plays}`
            : `${track.plays}/${goal} escutas`,
        ),
      );
      info.append(progress);
      const controls = element("div", "playlist-track-actions");
      if (completed) {
        const restart = element("button", "text-button playlist-track-restart");
        restart.type = "button";
        restart.title = "Ouvir do início";
        restart.setAttribute(
          "aria-label",
          `Ouvir do início: ${track.question}`,
        );
        restart.append(icon("restart"));
        restart.addEventListener("click", () => {
          completedOnly = true;
          choose(track, true, true);
        });
        controls.append(restart);
      }
      if (scopeIsLibrary()) {
        const menu = element("details", "audio-library-menu");
        const trigger = element("summary");
        trigger.setAttribute("aria-label", `Opções: ${track.question}`);
        trigger.title = "Opções do áudio";
        trigger.append(icon("more"));
        const actions = element("div", "audio-library-menu-actions");
        for (const [label, handler] of [
          ["Editar detalhes", () => openDetails(track)],
          ["Remover da playlist", () => edit("remove", track)],
          ["Excluir arquivo", () => openDelete(track)],
        ]) {
          const button = element("button", "text-button", label);
          button.type = "button";
          button.addEventListener("click", () => {
            menu.open = false;
            handler();
          });
          actions.append(button);
        }
        menu.append(trigger, actions);
        controls.append(menu);
      } else {
        const remove = element("button", "text-button");
        remove.type = "button";
        remove.disabled = editing;
        remove.append(icon("close"));
        remove.setAttribute(
          "aria-label",
          `Remover da playlist: ${track.question}`,
        );
        remove.title = "Remover da playlist";
        remove.addEventListener("click", () => edit("remove", track));
        controls.append(remove);
      }
      const length = element(
        "span",
        "playlist-track-duration",
        track.duration ? clock(track.duration) : "—",
      );
      const handle = dragHandle(row, track);
      if (completed) handle.replaceChildren(icon("check"));
      handle.disabled = sortMode !== "manual";
      if (handle.disabled)
        handle.title = "Selecione Ordem manual para reorganizar";
      row.append(handle, play, info, length, controls);
      (track.plays >= goal ? completedList : list).append(row);
    });
    const completedCount = completedList.children.length;
    $("playlist-pending-count").textContent = list.children.length;
    $("playlist-completed-count").textContent = completedCount;
    $("playlist-completed").hidden = !completedCount;
    $("playlist-pending-empty").hidden =
      list.children.length > 0 || total === 0;
    $("playlist-pending-empty").textContent =
      nextOffset !== null || tracks.length > visibleCount
        ? "As faixas carregadas já atingiram a meta. Carregue mais para ver o restante."
        : "Todas as faixas atingiram a meta atual. Aumente a meta para continuar.";
    $("playlist-loaded").textContent = `${displayed.length}/${total}`;
    $("playlist-page-count").textContent =
      `Mostrando ${displayed.length} de ${total} áudios`;
    $("playlist-pagination").hidden = !total;
    $("playlist-more-label").textContent = loading
      ? "Carregando…"
      : `Carregar mais ${Math.min(10, Math.max(0, total - displayed.length))}`;
    $("playlist-empty").textContent = [
      "most_played",
      "least_played",
      "unheard",
    ].includes(sortMode)
      ? "Nenhum áudio corresponde a esta opção. Escolha outra ordenação para ver suas faixas."
      : scopeIsLibrary()
        ? "Sua biblioteca está vazia. Adicione um áudio para começar a ouvir."
        : "Nenhum áudio nesta playlist. Adicione áudio aos cards na página Frases ou selecione outro baralho.";
    $("playlist-empty").hidden = total > 0;
    $("playlist-more").hidden =
      nextOffset === null && tracks.length <= visibleCount;
    updatePlayer();
  }
  async function page(append = false) {
    if (!context || loading) return;
    const token = generation,
      scope = { ...context },
      requestedGoal = goal,
      requestedSort = sortMode;
    loading = true;
    $("playlist-loading").hidden = false;
    $("playlist-more").disabled = true;
    $("playlist-more-label").textContent = "Carregando…";
    notice("playlist-error", "");
    const query = new URLSearchParams({
      limit: "10",
      offset: "0",
      goal: String(requestedGoal),
      sort: requestedSort,
    });
    if (scope.deckId) query.set("deck_id", scope.deckId);
    try {
      const raw = await queueRequest(scope, append ? "/query" : `?${query}`, {
        global: true,
        signal: controller.signal,
        timeout: 30000,
        ...(append
          ? {
              method: "POST",
              body: {
                deck_id: scope.deckId || null,
                goal: requestedGoal,
                sort: requestedSort,
                limit: 10,
                exclude_note_ids: tracks.map((t) => t.note_id),
              },
            }
          : {}),
      });
      if (
        token !== generation ||
        requestedGoal !== goal ||
        requestedSort !== sortMode
      )
        return;
      const data = normalizePage(scope, raw);
      tracks = append
        ? [
            ...tracks,
            ...data.items.filter(
              (item) => !tracks.some((old) => old.note_id === item.note_id),
            ),
          ]
        : data.items;
      nextOffset = data.next_offset;
      total = data.total;
      listened =
        data.listened +
        unsaved +
        pending
          .filter(
            (e) =>
              e.scope.learner === scope.learner &&
              (e.scope.source || "cards") === scope.source &&
              e.scope.deckId === scope.deckId,
          )
          .reduce((sum, e) => sum + e.body.listened, 0);
      for (const item of tracks) {
        for (const event of pending.filter(
          (e) =>
            e.scope.learner === scope.learner &&
            (e.scope.source || "cards") === scope.source &&
            e.note_id === item.note_id &&
            e.body.version === item.version,
        )) {
          // Freshly fetched rows do not include queued events that are offline.
          if (!append || data.items.some((t) => t.note_id === item.note_id)) {
            item.listened += event.body.listened;
            item.plays += Number(event.body.completed);
            item.position = event.body.position;
          }
        }
      }
      $("playlist-duration").textContent = durationLabel(data.duration);
      $("playlist-unknown").textContent = data.unknown_duration
        ? `${data.unknown_duration} sem duração identificada`
        : "";
      $("playlist-restore").hidden = !data.excluded;
      const refreshedSelection =
        selected &&
        tracks.find(
          (t) =>
            t.note_id === selected.note_id && t.version === selected.version,
        );
      if (refreshedSelection && refreshedSelection !== selected) {
        refreshedSelection.listened += unsaved;
        selected = refreshedSelection;
      }
      metrics();
      render();
      if (!selected) {
        selected = tracks.find((t) => t.plays < goal) || tracks[0] || null;
        if (selected) selected.position = 0;
        updatePlayer();
      }
    } catch (error) {
      if (token === generation && !controller.signal.aborted)
        notice(
          "playlist-error",
          `${error.message} Use Atualizar para tentar novamente.`,
        );
    } finally {
      if (token === generation) {
        loading = false;
        $("playlist-loading").hidden = true;
        $("playlist-more").disabled = false;
        $("playlist-more-label").textContent =
          `Carregar mais ${Math.min(10, Math.max(0, total - Math.min(visibleCount, tracks.length)))}`;
        if (requestedGoal !== goal || requestedSort !== sortMode) page();
      }
    }
  }
  async function edit(action, track = null) {
    if (editing || loading) return;
    editing = true;
    record();
    render();
    const scope = { ...context },
      token = generation;
    if (
      action === "down" &&
      tracks.at(-1)?.note_id === track?.note_id &&
      nextOffset !== null
    )
      await page(true);
    try {
      await queueRequest(scope, "", {
        global: true,
        method: "PATCH",
        body: {
          action,
          note_id: track?.note_id,
          deck_id: scope.deckId || null,
        },
      });
      if (token !== generation) return;
      if (action === "remove" && selected?.note_id === track.note_id) {
        release();
        selected = null;
      }
      const count = tracks.length;
      await page();
      while (tracks.length < count && nextOffset !== null) {
        const before = tracks.length;
        await page(true);
        if (before === tracks.length) break;
      }
    } catch (error) {
      if (token === generation) notice("playlist-error", error.message);
    } finally {
      editing = false;
      if (token === generation) render();
    }
  }
  async function choose(track, autoplay, fromStart = false, startAt = null) {
    release();
    selected = track;
    if (shuffle) shufflePlayed.add(track.note_id);
    notice("playlist-playback-status", "");
    updatePlayer();
    const token = playGeneration,
      scope = { ...context };
    downloadController = new AbortController();
    $("playlist-title").textContent = `Carregando: ${track.question}`;
    notice("playlist-error", "");
    try {
      const blob = await request(
        scope.source === "library"
          ? api(scope, `/${track.note_id}/audio`)
          : `/learners/${encodeURIComponent(scope.learner)}/notes/${track.note_id}/audio`,
        {
          raw: true,
          global: true,
          signal: AbortSignal.any([
            controller.signal,
            downloadController.signal,
          ]),
          timeout: scope.source === "library" ? 120000 : 30000,
        },
      );
      if (token !== playGeneration) return;
      objectUrl = URL.createObjectURL(blob);
      audio.src = objectUrl;
      audio.onloadedmetadata = () => {
        if (token !== playGeneration) return;
        audio.currentTime =
          startAt !== null
            ? startAt
            : !fromStart &&
                track.position > 0 &&
                track.position < audio.duration - 0.25
              ? track.position
              : 0;
        checkpoint();
        account();
        updatePlayer();
      };
      audio.load();
      updatePlayer();
      if (autoplay) await audio.play();
    } catch (error) {
      if (token === playGeneration)
        notice(
          "playlist-error",
          error.name === "NotAllowedError"
            ? "Toque em Reproduzir para iniciar o áudio."
            : `${error.message} Tente novamente ou escolha outra faixa.`,
        );
    } finally {
      if (token === playGeneration) updatePlayer();
    }
  }
  async function toggle() {
    if (pendingNext) {
      pausePlayback();
      return;
    }
    if (queuedNext) {
      const next = queuedNext;
      cancelGap();
      if (isQueued(next)) await choose(next, true);
      else {
        notice(
          "playlist-playback-status",
          "Escolha um áudio carregado para continuar.",
        );
        updatePlayer();
      }
      return;
    }
    if (!audio.src || audio.ended) {
      const next = queueTracks()[0];
      if (!next) {
        stopQueue();
        return;
      }
      await choose(next, true, true);
      return;
    }
    if (!audio.paused) audio.pause();
    else {
      try {
        await audio.play();
      } catch {
        notice(
          "playlist-error",
          "Não foi possível reproduzir. Escolha a faixa novamente ou tente Atualizar.",
        );
      }
    }
  }
  async function advance(direction, autoplay = true, automatic = false) {
    if (!automatic) cancelGap();
    const playNext = automatic ? automaticNext : choose;
    const loaded = tracks.slice(0, visibleCount);
    const allowed = queueTracks();
    if (!allowed.length) {
      stopQueue();
      return;
    }
    const index = loaded.findIndex((t) => t.note_id === selected?.note_id);
    if (shuffle && direction > 0) {
      let alternatives = allowed.filter(
        (t) => t.note_id !== selected?.note_id && !shufflePlayed.has(t.note_id),
      );
      if (!alternatives.length && $("playlist-repeat").value === "all") {
        shufflePlayed.clear();
        alternatives = allowed.filter(
          (t) => allowed.length === 1 || t.note_id !== selected?.note_id,
        );
      }
      if (alternatives.length) {
        await playNext(
          alternatives[Math.floor(Math.random() * alternatives.length)],
          autoplay,
        );
        return;
      }
    } else {
      const candidates =
        direction > 0
          ? loaded.slice(index + 1)
          : loaded.slice(0, index).reverse();
      const next = candidates.find(isQueued);
      if (next) {
        await playNext(next, autoplay);
        return;
      }
      if ($("playlist-repeat").value === "all") {
        await playNext(
          direction > 0 ? allowed[0] : allowed[allowed.length - 1],
          autoplay,
        );
        return;
      }
    }
    stopQueue();
  }
  function reset() {
    const fresh = {
      learner: state.learner,
      deckId: source === "cards" ? state.deckId : "",
      source,
    };
    if (
      context?.learner === fresh.learner &&
      context?.deckId === fresh.deckId &&
      context?.source === fresh.source
    )
      return;
    activeDrag = null;
    completedOnly = false;
    release();
    controller?.abort();
    controller = new AbortController();
    context = fresh;
    sortMode = "manual";
    try {
      const saved = localStorage.getItem(sortKey());
      if (sortModes.includes(saved)) sortMode = saved;
    } catch {}
    updateSortUI();
    gapSeconds = readGap();
    $("playlist-gap").value = String(gapSeconds);
    updateSourceUI();
    generation++;
    loading = false;
    tracks = [];
    visibleCount = 10;
    shufflePlayed.clear();
    notice("playlist-playback-status", "");
    nextOffset = null;
    selected = null;
    total = 0;
    listened = 0;
    metrics();
    render();
    const scope = { ...context },
      token = generation;
    page().then(async () => {
      if (!storyDeepLink || scope.source !== "library") return;
      const id = storyDeepLink;
      storyDeepLink = null;
      try {
        const data = await queueRequest(scope, `/${encodeURIComponent(id)}`, {
          global: true,
        });
        if (token !== generation) return;
        const track = normalizePage(scope, { items: [data] }).items[0];
        if (!tracks.some((item) => item.note_id === track.note_id))
          tracks.unshift(track);
        await choose(track, false);
        if (token !== generation) return;
        transcriptOpen = true;
        render();
        updateTranscript();
      } catch {
        if (token === generation)
          notice(
            "playlist-error",
            "A história de origem não está disponível neste perfil.",
          );
      }
    });
    sync();
  }
  audio.addEventListener("timeupdate", account);
  audio.addEventListener("seeking", checkpoint);
  audio.addEventListener("seeked", checkpoint);
  audio.addEventListener("play", () => {
    checkpoint();
    updatePlayer();
  });
  audio.addEventListener("pause", () => {
    account();
    record();
    updatePlayer();
  });
  audio.addEventListener("ended", async () => {
    account();
    record(
      Number.isFinite(audio.duration) && covered() >= audio.duration * 0.9,
    );
    const track = selected;
    if ($("playlist-repeat").value === "one" && isQueued(track))
      await automaticNext(track, true);
    else await advance(1, true, true);
  });
  audio.addEventListener("error", () => {
    if (audio.getAttribute("src"))
      notice(
        "playlist-error",
        "Este áudio não pôde ser reproduzido. Escolha outra faixa ou atualize a playlist.",
      );
  });
  $("playlist-play").addEventListener("click", toggle);
  $("playlist-next").addEventListener("click", () => advance(1));
  $("playlist-previous").addEventListener("click", () => advance(-1));
  function seekBy(seconds) {
    if (!audio.getAttribute("src") || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.max(
      0,
      Math.min(audio.duration, audio.currentTime + seconds),
    );
  }
  $("playlist-backward").addEventListener("click", () => seekBy(-5));
  $("playlist-forward").addEventListener("click", () => seekBy(5));
  document.addEventListener("keydown", (event) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      activeDrag ||
      state.screen !== "dashboard" ||
      $("playlist-page").hidden ||
      document.querySelector("dialog[open]") ||
      event.target?.closest?.("#playlist-transcript-text")
    )
      return;
    const target = event.target instanceof Element ? event.target : null;
    if (
      target?.closest(
        "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']",
      )
    )
      return;
    if (
      target?.closest("button, a, summary") &&
      !target.closest(".playlist-controls, .playlist-track-play")
    )
      return;
    if (event.code === "Space" && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) toggle();
    } else if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      if (event.repeat) return;
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      if (event.shiftKey) advance(direction);
      else seekBy(direction * 5);
    }
  });
  $("playlist-seek").addEventListener("input", (event) => {
    audio.currentTime = Number(event.target.value);
  });
  $("playlist-volume").addEventListener("input", (event) => {
    audio.volume = Number(event.target.value);
  });
  $("playlist-shuffle").addEventListener("click", () => {
    shuffle = !shuffle;
    $("playlist-shuffle").setAttribute("aria-pressed", String(shuffle));
    shufflePlayed.clear();
    if (shuffle && selected && audio.getAttribute("src"))
      shufflePlayed.add(selected.note_id);
  });
  $("playlist-play-completed").addEventListener("click", () => {
    const track = tracks.slice(0, visibleCount).find((t) => t.plays >= goal);
    if (!track) return;
    completedOnly = true;
    shufflePlayed.clear();
    choose(track, true, true);
  });
  $("playlist-gap").addEventListener("change", () => {
    const value = Number($("playlist-gap").value);
    if (![0, 2, 5, 10].includes(value)) return;
    gapSeconds = value;
    try {
      localStorage.setItem(gapKey(), String(value));
    } catch {}
    if (pendingNext) automaticNext(pendingNext, true);
  });
  $("playlist-sort").addEventListener("change", () => {
    record();
    sortMode = $("playlist-sort").value;
    try {
      localStorage.setItem(sortKey(), sortMode);
    } catch {}
    updateSortUI();
    completedOnly = false;
    visibleCount = 10;
    if (!loading) page();
  });
  $("playlist-goal").addEventListener("input", (event) =>
    event.target.setCustomValidity(""),
  );
  $("playlist-goal").addEventListener("change", async (event) => {
    const nextGoal = Number(event.target.value);
    if (
      !Number.isSafeInteger(nextGoal) ||
      nextGoal < 1 ||
      !event.target.checkValidity()
    ) {
      event.target.setCustomValidity(
        "Informe uma meta inteira maior que zero.",
      );
      event.target.reportValidity();
      return;
    }
    event.target.setCustomValidity("");
    goal = nextGoal;
    activeDrag = null;
    $("playlist-goal-status").textContent =
      `Meta atualizada para ${goal} escutas. As faixas foram reorganizadas.`;
    try {
      localStorage.setItem(goalKey(), goal);
    } catch {}
    record();
    render();
    visibleCount = 10;
    await sync();
    page();
  });
  $("playlist-more").addEventListener("click", async () => {
    if (loading) return;
    const token = generation,
      target = visibleCount + 10,
      paginationGoal = goal;
    while (tracks.length < target && nextOffset !== null) {
      const before = tracks.length;
      await page(true);
      if (token !== generation || paginationGoal !== goal) return;
      if (before === tracks.length) break;
    }
    if (token === generation && paginationGoal === goal) {
      visibleCount = Math.min(target, Math.max(visibleCount, tracks.length));
      notice("playlist-playback-status", "");
      render();
    }
  });
  $("playlist-restore").addEventListener("click", () => edit("restore"));
  $("playlist-reload").addEventListener("click", async () => {
    annotationKey = null;
    release();
    selected = null;
    await sync();
    await page();
  });
  window.addEventListener("mnemo:playlist-context", reset);
  window.addEventListener("online", () => {
    syncRetryAt = 0;
    sync();
  });
  window.addEventListener("pagehide", () => {
    cancelGap();
    audio.pause();
    updatePlayer();
    record();
    savePending();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) record();
  });
  setInterval(() => {
    if (selected && unsaved > 0) record();
    sync();
  }, 10000);

  function scopeIsLibrary() {
    return context?.source === "library";
  }
  function updateSourceUI() {
    const library = source === "library";
    $("playlist-cards-tab").setAttribute("aria-selected", String(!library));
    $("playlist-library-tab").setAttribute("aria-selected", String(library));
    $("playlist-cards-tab").tabIndex = library ? -1 : 0;
    $("playlist-library-tab").tabIndex = library ? 0 : -1;
    $("playlist-content").setAttribute(
      "aria-labelledby",
      library ? "playlist-library-tab" : "playlist-cards-tab",
    );
    $("playlist-deck-filter").hidden = library;
    $("audio-library-add").hidden = !library;
    document.querySelector("#playlist-page .playlist-intro").textContent =
      library
        ? "Seus áudios, no seu ritmo."
        : "Ouça as frases dos seus cards, no seu ritmo.";
    $("playlist-empty").textContent = library
      ? "Sua biblioteca está vazia. Adicione um áudio para começar a ouvir."
      : "Nenhum áudio nesta playlist. Adicione áudio aos cards na página Frases ou selecione outro baralho.";
    document.querySelector("#playlist-page .playlist-footnote").textContent =
      library
        ? "Os áudios desta biblioteca são independentes dos cards. Remover da playlist mantém o arquivo; para apagá-lo, use Excluir arquivo."
        : "Remover uma faixa afeta apenas a playlist. A escuta não altera as revisões dos cards.";
  }
  function switchSource(next) {
    if (source === next) return;
    source = next;
    try {
      localStorage.setItem("mnemo.playlist.source", source);
    } catch {}
    goal = readGoal();
    $("playlist-goal").value = goal;
    reset();
  }
  for (const [id, next] of [
    ["playlist-cards-tab", "cards"],
    ["playlist-library-tab", "library"],
  ]) {
    $(id).addEventListener("click", () => switchSource(next));
    $(id).addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      const library =
        event.key === "End" || (event.key !== "Home" && next === "cards");
      $(library ? "playlist-library-tab" : "playlist-cards-tab").focus();
      switchSource(library ? "library" : "cards");
    });
  }
  document.addEventListener("click", (event) => {
    for (const menu of document.querySelectorAll(".audio-library-menu[open]"))
      if (!menu.contains(event.target)) menu.open = false;
  });
  let uploadEntries = [],
    uploading = false,
    detailTrack = null,
    deleteTrack = null;
  function fileTitle(file) {
    return file.name.replace(/\.[^.]+$/, "").slice(0, 200);
  }
  function renderUploadFiles() {
    $("audio-library-upload-files").replaceChildren(
      ...uploadEntries.map((entry) => {
        const li = element("li");
        li.append(
          element("strong", "", entry.file.name),
          element(
            "span",
            entry.status === "error" ? "audio-library-upload-failed" : "",
            entry.message ||
              `${Math.max(1, Math.round(entry.file.size / 1024))} KB`,
          ),
        );
        return li;
      }),
    );
    $("audio-library-upload-title-field").hidden = uploadEntries.length !== 1;
  }
  $("audio-library-add").addEventListener("click", () => {
    uploadEntries = [];
    $("audio-library-upload-form").reset();
    notice("audio-library-upload-error", "");
    $("audio-library-upload-status").textContent = "";
    $("audio-library-upload-save").textContent = "Adicionar";
    renderUploadFiles();
    $("audio-library-upload-dialog").showModal();
  });
  $("audio-library-files").addEventListener("change", (event) => {
    uploadEntries = [...event.target.files].map((file) => ({
      file,
      status: "pending",
      message: "",
    }));
    $("audio-library-upload-title").value =
      uploadEntries.length === 1 ? fileTitle(uploadEntries[0].file) : "";
    renderUploadFiles();
  });
  $("audio-library-upload-cancel").addEventListener("click", () => {
    if (!uploading) $("audio-library-upload-dialog").close();
  });
  $("audio-library-upload-dialog").addEventListener("cancel", (event) => {
    if (uploading) event.preventDefault();
  });
  $("audio-library-upload-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (uploading || !uploadEntries.length) return;
    const scope = { ...context };
    uploading = true;
    for (const id of [
      "audio-library-upload-save",
      "audio-library-upload-cancel",
      "audio-library-files",
      "audio-library-upload-title",
      "audio-library-upload-description",
      "audio-library-upload-transcript",
      "audio-library-upload-image",
    ])
      $(id).disabled = true;
    notice("audio-library-upload-error", "");
    try {
      for (const [index, entry] of uploadEntries.entries()) {
        if (entry.status === "done") continue;
        entry.status = "uploading";
        entry.message = "Enviando…";
        renderUploadFiles();
        $("audio-library-upload-status").textContent =
          `Enviando ${index + 1} de ${uploadEntries.length}…`;
        try {
          if (entry.file.size > 100 * 1024 * 1024)
            throw new Error("O arquivo deve ter no máximo 100 MB.");
          const form = new FormData();
          form.append("audio", entry.file);
          form.append(
            "title",
            uploadEntries.length === 1
              ? $("audio-library-upload-title").value || fileTitle(entry.file)
              : fileTitle(entry.file),
          );
          form.append(
            "description",
            $("audio-library-upload-description").value,
          );
          form.append("transcript", $("audio-library-upload-transcript").value);
          const image = $("audio-library-upload-image").files[0];
          if (image) {
            if (image.size > 5 * 1024 * 1024)
              throw new Error("A imagem deve ter no máximo 5 MB.");
            const data = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.onerror = () =>
                reject(new Error("Não foi possível ler a imagem."));
              reader.readAsDataURL(image);
            });
            form.append("image", data);
          }
          await queueRequest(scope, "/upload", {
            method: "POST",
            body: form,
            timeout: 180000,
          });
          entry.status = "done";
          entry.message = "Adicionado";
        } catch (error) {
          entry.status = "error";
          entry.message = error.message;
        }
        renderUploadFiles();
      }
      const failures = uploadEntries.filter(
        (entry) => entry.status === "error",
      ).length;
      $("audio-library-upload-status").textContent = "";
      if (!failures) {
        $("audio-library-upload-dialog").close();
        toast(
          `${uploadEntries.length} ${uploadEntries.length === 1 ? "áudio adicionado" : "áudios adicionados"}.`,
        );
      } else {
        notice(
          "audio-library-upload-error",
          `${failures} ${failures === 1 ? "arquivo não foi adicionado" : "arquivos não foram adicionados"}. Confira a lista e tente novamente.`,
        );
        $("audio-library-upload-save").textContent = "Tentar pendentes";
      }
      if (
        context?.learner === scope.learner &&
        context?.source === scope.source
      ) {
        visibleCount = 10;
        await page();
      }
    } finally {
      uploading = false;
      for (const id of [
        "audio-library-upload-save",
        "audio-library-upload-cancel",
        "audio-library-files",
        "audio-library-upload-title",
        "audio-library-upload-description",
        "audio-library-upload-transcript",
        "audio-library-upload-image",
      ])
        $(id).disabled = false;
    }
  });
  function openDetails(track) {
    detailTrack = { ...track, scope: { ...context } };
    $("audio-library-title").value = track.question;
    $("audio-library-description").value = track.answer;
    $("audio-library-transcript").value = track.transcript || "";
    notice("audio-library-details-error", "");
    $("audio-library-details-dialog").showModal();
  }
  $("audio-library-details-cancel").addEventListener("click", () =>
    $("audio-library-details-dialog").close(),
  );
  $("audio-library-details-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const track = detailTrack;
    if (!track) return;
    $("audio-library-details-save").disabled = true;
    try {
      await queueRequest(track.scope, `/${track.note_id}`, {
        method: "PATCH",
        body: {
          title: $("audio-library-title").value,
          description: $("audio-library-description").value,
          transcript: $("audio-library-transcript").value,
        },
      });
      $("audio-library-details-dialog").close();
      if (
        context?.learner === track.scope.learner &&
        context?.source === track.scope.source
      ) {
        visibleCount = 10;
        await page();
      }
    } catch (error) {
      notice("audio-library-details-error", error.message);
    } finally {
      $("audio-library-details-save").disabled = false;
    }
  });
  function openDelete(track) {
    deleteTrack = { ...track, scope: { ...context } };
    $("audio-library-delete-name").textContent = track.question;
    notice("audio-library-delete-error", "");
    $("audio-library-delete-dialog").showModal();
  }
  $("audio-library-delete-cancel").addEventListener("click", () =>
    $("audio-library-delete-dialog").close(),
  );
  $("audio-library-delete-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const track = deleteTrack;
    if (!track) return;
    $("audio-library-delete-save").disabled = true;
    try {
      await queueRequest(track.scope, `/${track.note_id}`, {
        method: "DELETE",
        body: { confirm: true },
      });
      if (
        selected?.note_id === track.note_id &&
        context.source === track.scope.source
      ) {
        release();
        selected = null;
      }
      $("audio-library-delete-dialog").close();
      if (
        context?.learner === track.scope.learner &&
        context?.source === track.scope.source
      ) {
        visibleCount = 10;
        await page();
      }
    } catch (error) {
      notice("audio-library-delete-error", error.message);
    } finally {
      $("audio-library-delete-save").disabled = false;
    }
  });
  if ("mediaSession" in navigator) {
    for (const [action, handler] of Object.entries({
      play: () => {
        if (!pendingNext && audio.paused) toggle();
      },
      pause: pausePlayback,
      previoustrack: () => advance(-1),
      nexttrack: () => advance(1),
    })) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {}
    }
  }
  reset();
})();
