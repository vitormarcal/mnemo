"use strict";

// Voice selection and preview lifecycle, independent of the study session.
const speechUi = (() => {
  const el = (id) => document.getElementById(id);
  let config;
  let catalog;
  let voicesPromise;
  let editorToken = 0;
  let dialogToken = 0;
  let editorAbort;
  let dialogAbort;
  let editorUrl;
  let dialogUrl;
  let uploadUrl;
  let target;
  let dialogBusy = false;
  const defaultSettings = { voice: "en-US-AvaNeural", rate: 0 };
  const defaults = (deckId) =>
    config.decks().find((deck) => deck.id === deckId)?.speech ||
    defaultSettings;

  function message(id, text = "") {
    el(id).textContent = text;
    el(id).hidden = !text;
  }

  async function voices() {
    if (catalog) return catalog;
    if (!voicesPromise) {
      voicesPromise = config
        .request("/speech/voices", { global: true, timeout: 50000 })
        .then((data) => (catalog = data))
        .finally(() => (voicesPromise = null));
    }
    return voicesPromise;
  }

  function voiceOptions(id, settings) {
    const select = el(id);
    select.replaceChildren();
    const groups = new Map();
    const names = new Intl.DisplayNames(["pt-BR"], { type: "language" });
    for (const voice of catalog || []) {
      if (!groups.has(voice.locale)) groups.set(voice.locale, []);
      groups.get(voice.locale).push(voice);
    }
    const order = [...groups.keys()].sort((a, b) => {
      const rank = (locale) =>
        locale.startsWith("en-") ? 0 : locale === "pt-BR" ? 1 : 2;
      return rank(a) - rank(b) || a.localeCompare(b);
    });
    for (const locale of order) {
      const group = document.createElement("optgroup");
      group.label = names.of(locale);
      for (const voice of groups.get(locale)) {
        const gender =
          { Female: "feminina", Male: "masculina" }[voice.gender] ||
          voice.gender;
        group.append(
          new Option(
            `${voice.id
              .split("-")
              .slice(2)
              .join("-")
              .replace(/Neural$/, "")} · ${gender}`,
            voice.id,
          ),
        );
      }
      select.append(group);
    }
    if (!(catalog || []).some((voice) => voice.id === settings.voice)) {
      select.prepend(
        new Option(`${settings.voice} · voz salva`, settings.voice),
      );
    }
    select.value = settings.voice;
  }

  function choose(prefix, settings) {
    voiceOptions(`${prefix}-voice`, settings);
    const rate = el(`${prefix}-rate`);
    if (
      ![...rate.options].some(
        (option) => option.value === String(settings.rate),
      )
    ) {
      rate.append(
        new Option(
          `${settings.rate > 0 ? "+" : ""}${settings.rate}%`,
          String(settings.rate),
        ),
      );
    }
    rate.value = String(settings.rate);
  }

  function settings(prefix) {
    return {
      voice: el(`${prefix}-voice`).value,
      rate: Number(el(`${prefix}-rate`).value),
    };
  }

  function clearPreview(kind) {
    const editor = kind === "editor";
    if (editor) {
      editorToken++;
      editorAbort?.abort();
    } else {
      dialogToken++;
      dialogAbort?.abort();
    }
    const player = el(editor ? "tts-editor-preview" : "speech-preview");
    player.pause();
    player.removeAttribute("src");
    player.load();
    player.hidden = true;
    const url = editor ? editorUrl : dialogUrl;
    if (url) URL.revokeObjectURL(url);
    if (editor) editorUrl = null;
    else dialogUrl = null;
    el(editor ? "preview-voice" : "speech-preview-button").disabled = false;
  }

  async function preview(kind) {
    const editor = kind === "editor";
    const text = editor ? el("phrase-question").value.trim() : target.text;
    const errorId = editor ? "speech-editor-error" : "speech-error";
    if (!text) {
      message(errorId, "Escreva a frase para ouvir uma prévia.");
      return;
    }
    clearPreview(kind);
    const token = editor ? editorToken : dialogToken;
    const learner = config.learner();
    const controller = new AbortController();
    if (editor) editorAbort = controller;
    else dialogAbort = controller;
    const button = el(editor ? "preview-voice" : "speech-preview-button");
    button.disabled = true;
    message(errorId, "Gerando prévia…");
    try {
      const chosen = settings(editor ? "phrase" : "speech");
      const blob = await config.request("/speech/preview", {
        global: true,
        method: "POST",
        raw: true,
        timeout: 50000,
        signal: controller.signal,
        body: { text, ...chosen },
      });
      if (
        learner !== config.learner() ||
        token !== (editor ? editorToken : dialogToken)
      )
        return;
      const player = el(editor ? "tts-editor-preview" : "speech-preview");
      const url = URL.createObjectURL(blob);
      if (editor) editorUrl = url;
      else dialogUrl = url;
      player.src = url;
      player.hidden = false;
      message(errorId);
      try {
        await player.play();
      } catch {
        /* The controls remain available. */
      }
    } catch (error) {
      if (
        !controller.signal.aborted &&
        token === (editor ? editorToken : dialogToken)
      )
        message(errorId, error.message);
    } finally {
      if (token === (editor ? editorToken : dialogToken))
        button.disabled = false;
    }
  }

  function uploadChanged() {
    if (!config) return;
    const clipped =
      !el("story-clip-section").hidden && el("story-clip-enabled").checked;
    const uploaded = Boolean(el("phrase-audio").files.length) || clipped;
    el("speech-editor-controls").disabled =
      uploaded || !el("generate-audio").checked;
    el("speech-editor-controls").hidden =
      uploaded || !el("generate-audio").checked;
    el("generate-audio").disabled = uploaded;
    clearPreview("editor");
    message("speech-editor-error");
  }

  async function openEditor() {
    clearPreview("editor");
    const learner = config.learner();
    const chosen = defaults(el("phrase-deck").value);
    choose("phrase", chosen);
    uploadChanged();
    try {
      await voices();
      if (learner !== config.learner() || !el("phrase-dialog").open) return;
      // Populate without changing edits made while the catalog was loading.
      choose("phrase", settings("phrase"));
    } catch (error) {
      if (learner === config.learner() && el("phrase-dialog").open)
        message("speech-editor-error", error.message);
    }
  }

  function clearUploadPreview() {
    const player = el("speech-upload-preview");
    player.pause();
    player.removeAttribute("src");
    player.load();
    player.hidden = true;
    if (uploadUrl) URL.revokeObjectURL(uploadUrl);
    uploadUrl = null;
  }
  function syncAudioDialog() {
    const upload =
      target?.mode !== "defaults" && el("speech-audio-mode").value === "upload";
    el("speech-audio-choice").hidden = target?.mode === "defaults";
    el("speech-upload-fields").hidden = !upload;
    el("speech-upload-file").disabled = !upload;
    el("speech-upload-file").required = upload;
    el("speech-generation-fields").hidden = upload;
    el("speech-generation-fields").disabled = upload;
    el("speech-save").textContent =
      target?.mode === "defaults"
        ? "Salvar padrão"
        : upload
          ? "Salvar arquivo"
          : "Gerar novamente";
    el("speech-upload-preview").pause();
    clearPreview("dialog");
    message("speech-error");
  }
  function selectUploadFile() {
    clearUploadPreview();
    const input = el("speech-upload-file");
    input.setCustomValidity("");
    message("speech-error");
    const file = input.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      const text = "O arquivo deve ter no máximo 10 MB.";
      input.setCustomValidity(text);
      message("speech-error", text);
      return;
    }
    uploadUrl = URL.createObjectURL(file);
    el("speech-upload-preview").src = uploadUrl;
    el("speech-upload-preview").hidden = false;
  }
  async function openDialog(value) {
    target = value;
    el("speech-shared-audio").hidden = !value.reverseEnabled;
    el("speech-audio-mode").value = "voice";
    el("speech-upload-file").value = "";
    el("speech-upload-file").setCustomValidity("");
    clearUploadPreview();
    syncAudioDialog();
    message("speech-error");
    clearPreview("dialog");
    const learner = config.learner();
    el("speech-title").textContent =
      value.mode === "defaults" ? "Voz do baralho" : "Áudio da frase";
    el("speech-deck-field").hidden = value.mode !== "defaults";
    el("speech-text").textContent =
      value.mode === "defaults"
        ? "A nova voz será usada nos próximos áudios. Os existentes continuam iguais."
        : value.text;
    el("speech-save").textContent =
      value.mode === "defaults" ? "Salvar padrão" : "Gerar novamente";
    el("speech-deck").replaceChildren(
      ...config.decks().map((deck) => new Option(deck.name, deck.id)),
    );
    el("speech-deck").value = value.deck;
    choose("speech", defaults(value.deck));
    el("speech-dialog").showModal();
    try {
      await voices();
      if (learner === config.learner() && el("speech-dialog").open)
        choose("speech", settings("speech"));
    } catch (error) {
      if (
        learner === config.learner() &&
        el("speech-dialog").open &&
        (target?.mode === "defaults" ||
          el("speech-audio-mode").value === "voice")
      )
        message("speech-error", error.message);
    }
  }

  async function save(event) {
    event.preventDefault();
    if (dialogBusy) return;
    const snapshot = { ...target, deck: el("speech-deck").value };
    const learner = config.learner();
    const upload =
      snapshot.mode !== "defaults" &&
      el("speech-audio-mode").value === "upload";
    const file = el("speech-upload-file").files[0];
    if (upload && (!file || file.size > 10 * 1024 * 1024)) {
      message(
        "speech-error",
        file
          ? "O arquivo deve ter no máximo 10 MB."
          : "Selecione um arquivo de áudio.",
      );
      return;
    }
    dialogBusy = true;
    el("speech-fields").disabled = true;
    el("speech-save").disabled = true;
    message(
      "speech-error",
      snapshot.mode === "defaults"
        ? "Salvando…"
        : upload
          ? "Enviando áudio…"
          : "Gerando áudio…",
    );
    try {
      const body = upload ? new FormData() : settings("speech");
      if (upload) {
        body.append("audio", file);
        body.append("expected_revision", snapshot.revision);
      }
      await config.request(
        upload
          ? `/notes/${snapshot.note}/audio/upload`
          : snapshot.mode === "defaults"
            ? `/decks/${snapshot.deck}/speech`
            : `/notes/${snapshot.note}/audio`,
        {
          method: snapshot.mode === "defaults" ? "PATCH" : "POST",
          body,
          timeout: 60000,
        },
      );
      if (learner !== config.learner()) return;
      el("speech-dialog").close();
      await config.refresh({
        quiet: true,
        refreshLibrary: snapshot.mode !== "defaults",
      });
      config.toast(
        snapshot.mode === "defaults"
          ? "Voz padrão salva."
          : "Áudio atualizado.",
      );
    } catch (error) {
      if (learner === config.learner()) message("speech-error", error.message);
    } finally {
      dialogBusy = false;
      el("speech-fields").disabled = false;
      el("speech-save").disabled = false;
    }
  }

  function init(options) {
    config = options;
    el("generate-audio").addEventListener("change", uploadChanged);
    el("phrase-audio").addEventListener("change", uploadChanged);
    for (const id of ["phrase-question", "phrase-voice", "phrase-rate"]) {
      el(id).addEventListener("input", () => clearPreview("editor"));
    }
    el("phrase-deck").addEventListener("change", openEditor);
    el("phrase-dialog").addEventListener("close", () => clearPreview("editor"));
    el("preview-voice").addEventListener("click", () => preview("editor"));
    el("voice-settings-button").addEventListener("click", () =>
      openDialog({
        mode: "defaults",
        deck: config.deck() || config.decks()[0]?.id,
        text: "Hello! Welcome to your next review.",
      }),
    );
    el("speech-deck").addEventListener("change", () => {
      clearPreview("dialog");
      choose("speech", defaults(el("speech-deck").value));
    });
    for (const id of ["speech-voice", "speech-rate"])
      el(id).addEventListener("change", () => clearPreview("dialog"));
    el("speech-preview-button").addEventListener("click", () =>
      preview("dialog"),
    );
    el("speech-form").addEventListener("submit", save);
    el("speech-audio-mode").addEventListener("change", syncAudioDialog);
    el("speech-upload-file").addEventListener("change", selectUploadFile);
    el("speech-dialog").addEventListener("close", () => {
      clearPreview("dialog");
      clearUploadPreview();
    });
    el("speech-dialog").addEventListener("cancel", (event) => {
      if (dialogBusy) event.preventDefault();
    });
  }

  return {
    init,
    openEditor,
    uploadChanged,
    creationSettings: () =>
      el("generate-audio").checked && !el("phrase-audio").files.length
        ? settings("phrase")
        : null,
    openRegenerate: (phrase) =>
      openDialog({
        mode: "regenerate",
        note: phrase.note.id,
        revision: phrase.note.revision,
        reverseEnabled: phrase.note.reverse_enabled,
        deck: phrase.card.deck_id,
        text: phrase.note.content.question,
      }),
    canClose: (id) => id !== "speech-dialog" || !dialogBusy,
  };
})();
