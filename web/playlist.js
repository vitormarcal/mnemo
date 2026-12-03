"use strict";

(() => {
  if (!isPlaylistPage) return;
  const audio = $("playlist-audio");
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
    resumeTarget = null,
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
    if (![5, 10, 20].includes(goal)) goal = 10;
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
    $("playlist-play").textContent = playing ? "Ⅱ" : "▶";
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
    for (const row of $("playlist-tracks").children) {
      const active = row.dataset.noteId === selected?.note_id;
      row.classList.toggle("active", active);
      const button = row.querySelector(".playlist-track-play");
      button.textContent = active && playing ? "Ⅱ" : "▶";
      button.setAttribute(
        "aria-label",
        `${active && playing ? "Pausar" : "Ouvir"}: ${row.dataset.question}`,
      );
    }
  }
  function render() {
    const list = $("playlist-tracks");
    list.replaceChildren();
    tracks.forEach((track, index) => {
      const row = element("li", "playlist-track");
      row.dataset.noteId = track.note_id;
      row.dataset.question = track.question;
      const play = element("button", "playlist-track-play", "▶");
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
      for (let i = 0; i < goal; i++)
        bars.append(element("span", i < track.plays ? "filled" : ""));
      progress.append(
        bars,
        element("small", "", `${track.plays}/${goal} escutas`),
      );
      info.append(progress);
      const controls = element("div", "playlist-track-actions");
      for (const [action, icon, label, disabled] of [
        ["up", "↑", "Mover para cima", index === 0],
        [
          "down",
          "↓",
          "Mover para baixo",
          index === tracks.length - 1 && nextOffset === null,
        ],
        ["remove", "×", "Remover da playlist", false],
      ]) {
        const button = element("button", "text-button", icon);
        button.type = "button";
        button.disabled = disabled || editing;
        button.setAttribute("aria-label", `${label}: ${track.question}`);
        button.title = label;
        button.addEventListener("click", () => edit(action, track));
        controls.append(button);
      }
      const length = element(
        "span",
        "playlist-track-duration",
        track.duration ? clock(track.duration) : "—",
      );
      row.append(play, info, length, controls);
      list.append(row);
    });
    $("playlist-loaded").textContent = `${tracks.length}/${total}`;
    $("playlist-empty").hidden = total > 0;
    $("playlist-more").hidden = nextOffset === null;
    updatePlayer();
  }
  async function page(append = false) {
    if (!context || loading) return;
    const token = generation,
      scope = { ...context };
    loading = true;
    $("playlist-loading").hidden = false;
    $("playlist-more").disabled = true;
    notice("playlist-error", "");
    const query = new URLSearchParams({
      limit: "50",
      offset: String(append ? nextOffset || 0 : 0),
    });
    if (scope.deckId) query.set("deck_id", scope.deckId);
    try {
      const data = await request(api(scope, `?${query}`), {
        global: true,
        signal: controller.signal,
        timeout: 30000,
      });
      if (token !== generation) return;
      tracks = append ? [...tracks, ...data.items] : data.items;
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
      if (!append) resumeTarget = data.resume_note_id;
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
      metrics();
      render();
      if (!selected) {
        const resumed = tracks.find((t) => t.note_id === resumeTarget);
        selected =
          resumed ||
          (!resumeTarget || nextOffset === null ? tracks[0] || null : null);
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
      }
    }
    if (
      token === generation &&
      !selected &&
      resumeTarget &&
      nextOffset !== null
    )
      await page(true);
  }
  async function allPages() {
    while (nextOffset !== null) {
      const before = nextOffset;
      await page(true);
      if (before === nextOffset) break;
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
        const before = nextOffset;
        await page(true);
        if (before === nextOffset) break;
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
    const token = generation;
    if (direction > 0 && nextOffset !== null) await page(true);
    if (token !== generation || !tracks.length) return;
    let index = tracks.findIndex((t) => t.note_id === selected?.note_id);
    if (shuffle && direction > 0 && tracks.length > 1) {
      const alternatives = tracks.filter(
        (t) => t.note_id !== selected?.note_id,
      );
      await choose(
        alternatives[Math.floor(Math.random() * alternatives.length)],
        autoplay,
      );
      return;
    }
    index += direction;
    if (index >= tracks.length || index < 0) {
      if ($("playlist-repeat").value !== "all") return;
      index = (index + tracks.length) % tracks.length;
    }
    await choose(tracks[index], autoplay);
  }
  function reset() {
    const fresh = { learner: state.learner, deckId: state.deckId };
    if (context?.learner === fresh.learner && context?.deckId === fresh.deckId)
      return;
    release();
    controller?.abort();
    controller = new AbortController();
    context = fresh;
    generation++;
    loading = false;
    tracks = [];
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
  $("playlist-backward").addEventListener("click", () => {
    if (audio.src) audio.currentTime = Math.max(0, audio.currentTime - 5);
  });
  $("playlist-forward").addEventListener("click", () => {
    if (Number.isFinite(audio.duration))
      audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
  });
  $("playlist-seek").addEventListener("input", (event) => {
    audio.currentTime = Number(event.target.value);
  });
  $("playlist-volume").addEventListener("input", (event) => {
    audio.volume = Number(event.target.value);
  });
  $("playlist-shuffle").addEventListener("click", async () => {
    shuffle = !shuffle;
    $("playlist-shuffle").setAttribute("aria-pressed", String(shuffle));
    if (shuffle) await allPages();
  });
  $("playlist-goal").addEventListener("change", (event) => {
    goal = Number(event.target.value);
    try {
      localStorage.setItem("mnemo.playlist.goal", goal);
    } catch {}
    render();
  });
  $("playlist-more").addEventListener("click", () => page(true));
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
