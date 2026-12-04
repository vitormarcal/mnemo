"use strict";

(() => {
  if (!isPlaylistPage) return;
  const audio = $("playlist-audio");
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
      await request(api(scope), {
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
    goal = Number(localStorage.getItem("mnemo.playlist.goal")) || 10;
    if (!Number.isSafeInteger(goal) || goal < 1) goal = 10;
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
    `/learners/${encodeURIComponent(scope.learner)}/playlist${path}`;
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
  async function sync() {
    if (syncing || !pending.length) return;
    syncing = true;
    try {
      while (pending.length) {
        const event = pending[0];
        try {
          await request(api(event.scope, `/${event.note_id}/progress`), {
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
          notice(
            "playlist-save-error",
            "Escuta guardada neste navegador. Vamos tentar sincronizar novamente quando houver conexão.",
          );
          return;
        }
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
          `${selected.question} atingiu a meta de ${goal} escutas e foi para Meta concluída.`;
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
  function release() {
    playGeneration++;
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
  function updatePlayer() {
    const playing = !audio.paused && !audio.ended;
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
      selected?.answer || "Os áudios dos seus cards aparecem abaixo.";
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
    ].slice(0, visibleCount);
    displayed.forEach((track) => {
      const row = element("li", "playlist-track");
      row.dataset.noteId = track.note_id;
      row.dataset.question = track.question;
      const play = element("button", "playlist-track-play");
      play.type = "button";
      play.addEventListener("click", () => {
        if (selected?.note_id === track.note_id && audio.src) toggle();
        else choose(track, true);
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
        element("small", "", `${track.plays}/${goal} escutas`),
      );
      info.append(progress);
      const controls = element("div", "playlist-track-actions");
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
      const length = element(
        "span",
        "playlist-track-duration",
        track.duration ? clock(track.duration) : "—",
      );
      row.append(dragHandle(row, track), play, info, length, controls);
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
    $("playlist-empty").hidden = total > 0;
    $("playlist-more").hidden =
      nextOffset === null && tracks.length <= visibleCount;
    updatePlayer();
  }
  async function page(append = false) {
    if (!context || loading) return;
    const token = generation,
      scope = { ...context },
      requestedGoal = goal;
    loading = true;
    $("playlist-loading").hidden = false;
    $("playlist-more").disabled = true;
    $("playlist-more-label").textContent = "Carregando…";
    notice("playlist-error", "");
    const query = new URLSearchParams({
      limit: "10",
      offset: "0",
      goal: String(requestedGoal),
    });
    if (scope.deckId) query.set("deck_id", scope.deckId);
    try {
      const data = await request(api(scope, append ? "/query" : `?${query}`), {
        global: true,
        signal: controller.signal,
        timeout: 30000,
        ...(append
          ? {
              method: "POST",
              body: {
                deck_id: scope.deckId || null,
                goal: requestedGoal,
                limit: 10,
                exclude_note_ids: tracks.map((t) => t.note_id),
              },
            }
          : {}),
      });
      if (token !== generation || requestedGoal !== goal) return;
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
              e.scope.deckId === scope.deckId,
          )
          .reduce((sum, e) => sum + e.body.listened, 0);
      for (const item of tracks) {
        for (const event of pending.filter(
          (e) =>
            e.scope.learner === scope.learner &&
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
        if (requestedGoal !== goal) page();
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
      await request(api(scope), {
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
  async function choose(track, autoplay) {
    release();
    selected = track;
    if (shuffle) shufflePlayed.add(track.note_id);
    notice("playlist-playback-status", "");
    updatePlayer();
    const token = playGeneration,
      scope = { ...context };
    $("playlist-title").textContent = `Carregando: ${track.question}`;
    notice("playlist-error", "");
    try {
      const blob = await request(
        `/learners/${encodeURIComponent(scope.learner)}/notes/${track.note_id}/audio`,
        { raw: true, global: true, signal: controller.signal, timeout: 30000 },
      );
      if (token !== playGeneration) return;
      objectUrl = URL.createObjectURL(blob);
      audio.src = objectUrl;
      audio.onloadedmetadata = () => {
        if (token !== playGeneration) return;
        audio.currentTime =
          track.position > 0 && track.position < audio.duration - 0.25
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
    if (!selected) selected = tracks[0];
    if (!selected) return;
    if (!audio.src) {
      await choose(selected, true);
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
  async function advance(direction, autoplay = true) {
    const allowed = tracks.slice(0, visibleCount);
    if (!allowed.length) return;
    let index = allowed.findIndex((t) => t.note_id === selected?.note_id);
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
        await choose(
          alternatives[Math.floor(Math.random() * alternatives.length)],
          autoplay,
        );
        return;
      }
    } else {
      index += direction;
      if (index >= 0 && index < allowed.length) {
        await choose(allowed[index], autoplay);
        return;
      }
      if ($("playlist-repeat").value === "all") {
        await choose(
          allowed[(index + allowed.length) % allowed.length],
          autoplay,
        );
        return;
      }
    }
    audio.pause();
    updatePlayer();
    notice(
      "playlist-playback-status",
      nextOffset !== null
        ? "Fim dos áudios carregados. Use Carregar mais para continuar."
        : "Fim da playlist.",
    );
  }
  function reset() {
    const fresh = { learner: state.learner, deckId: state.deckId };
    if (context?.learner === fresh.learner && context?.deckId === fresh.deckId)
      return;
    activeDrag = null;
    release();
    controller?.abort();
    controller = new AbortController();
    context = fresh;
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
    page();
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
    if ($("playlist-repeat").value === "one") await choose(track, true);
    else await advance(1);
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
      document.querySelector("dialog[open]")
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
      localStorage.setItem("mnemo.playlist.goal", goal);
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
    release();
    selected = null;
    await sync();
    await page();
  });
  window.addEventListener("mnemo:playlist-context", reset);
  window.addEventListener("online", sync);
  window.addEventListener("pagehide", () => {
    audio.pause();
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
  if ("mediaSession" in navigator) {
    for (const [action, handler] of Object.entries({
      play: () => {
        if (audio.paused) toggle();
      },
      pause: () => audio.pause(),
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
