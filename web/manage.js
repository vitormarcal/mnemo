"use strict";

let editingPhrase;
let editBusy = false;
let manageBusy = false;
function managementCanClose(id) {
  return (
    !(id === "manage-dialog" && manageBusy) &&
    !(id === "edit-dialog" && editBusy)
  );
}
function openEdit(phrase) {
  editingPhrase = phrase;
  $("edit-reverse").hidden = !phrase.note.reverse_enabled;
  storySourceLink($("edit-source"), phrase.note.source);
  $("edit-question").value = phrase.note.content.question;
  $("edit-answer").value = phrase.note.content.answer;
  $("edit-explanation").value = phrase.note.content.explanation || "";
  notice("edit-error", "");
  $("edit-dialog").showModal();
}
async function editAction(action) {
  if (editBusy) return;
  editBusy = true;
  for (const button of $("edit-dialog").querySelectorAll("button"))
    button.disabled = true;
  notice("edit-error", "");
  try {
    await action();
    window.dispatchEvent(new Event("mnemo:notes-changed"));
    $("edit-dialog").close();
    await loadDashboard({ quiet: true });
  } catch (error) {
    notice("edit-error", error.message);
  } finally {
    editBusy = false;
    for (const button of $("edit-dialog").querySelectorAll("button"))
      button.disabled = false;
  }
}
$("edit-dialog").addEventListener("cancel", (event) => {
  if (editBusy) event.preventDefault();
});
$("edit-form").addEventListener("submit", (event) => {
  event.preventDefault();
  editAction(() =>
    request(`/notes/${editingPhrase.note.id}`, {
      method: "PATCH",
      body: {
        question: $("edit-question").value,
        answer: $("edit-answer").value,
        explanation: $("edit-explanation").value,
        expected_revision: editingPhrase.note.revision,
      },
    }),
  );
});
$("delete-phrase").addEventListener("click", () => {
  if (
    !confirm(
      editingPhrase.note.reverse_enabled
        ? "Excluir os cards original e reverso e seus históricos? Um backup completo será criado antes."
        : "Excluir esta frase e seu histórico? Um backup completo será criado antes.",
    )
  )
    return;
  editAction(() =>
    request(`/notes/${editingPhrase.note.id}`, {
      method: "DELETE",
      body: { expected_revision: editingPhrase.note.revision, confirm: true },
      timeout: 300000,
    }),
  );
});
function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = element("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function manageAction(action) {
  if (manageBusy) return;
  manageBusy = true;
  for (const control of $("manage-dialog").querySelectorAll("button,input"))
    control.disabled = true;
  notice("manage-error", "");
  notice("manage-message", "Processando…");
  try {
    await action();
    notice("manage-message", "Concluído.");
  } catch (error) {
    notice("manage-message", "");
    notice("manage-error", error.message);
  } finally {
    manageBusy = false;
    for (const control of $("manage-dialog").querySelectorAll("button,input"))
      control.disabled = false;
  }
}
$("manage-dialog").addEventListener("cancel", (event) => {
  if (manageBusy) event.preventDefault();
});
async function loadBackups() {
  const backups = await request("/backups", { global: true });
  $("backup-list").replaceChildren(
    ...backups.map((backup) => {
      const row = element("div", "backup-row");
      row.append(
        element(
          "span",
          "",
          `${new Date(backup.created_at).toLocaleString("pt-BR")} · ${(backup.size / 1048576).toFixed(1)} MB`,
        ),
      );
      const save = element("button", "text-button", "Baixar");
      save.addEventListener("click", () =>
        manageAction(async () =>
          download(
            await request(`/backups/${backup.id}`, {
              global: true,
              raw: true,
              timeout: 300000,
            }),
            backup.id,
          ),
        ),
      );
      const restore = element("button", "text-button", "Restaurar");
      restore.addEventListener("click", () => {
        if (
          !confirm(
            "Substituir TODOS os perfis por este backup? Será criada uma cópia de segurança dos dados atuais.",
          )
        )
          return;
        manageAction(async () => {
          await request(`/backups/${backup.id}/restore`, {
            global: true,
            method: "POST",
            body: { confirm: true },
            timeout: 300000,
          });
          await loadBackups();
          await loadDashboard({ quiet: true });
        });
      });
      row.append(save, restore);
      return row;
    }),
  );
  if (!backups.length) $("backup-list").textContent = "Nenhum backup ainda.";
  if (manageBusy)
    for (const button of $("backup-list").querySelectorAll("button"))
      button.disabled = true;
}
$("manage-button").addEventListener("click", () => {
  $("manage-dialog").showModal();
  manageAction(loadBackups);
});
$("create-backup").addEventListener("click", () =>
  manageAction(async () => {
    await request("/backups", {
      global: true,
      method: "POST",
      timeout: 300000,
    });
    await loadBackups();
  }),
);
$("export-collection").addEventListener("click", () =>
  manageAction(async () => {
    download(
      await request("/collection", { raw: true, timeout: 300000 }),
      "mnemo.colpkg",
    );
  }),
);
$("import-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const file = $("import-package").files[0];
  if (!file) return;
  if (file.size > 100 * 1048576) {
    notice("manage-error", "A coleção deve ter no máximo 100 MB.");
    return;
  }
  if (
    !confirm(
      `Substituir o perfil “${state.learner}” por esta coleção? Um backup será criado antes.`,
    )
  )
    return;
  const body = new FormData();
  body.set("package", file);
  body.set("confirm", "true");
  manageAction(async () => {
    await request("/collection", { method: "POST", body, timeout: 300000 });
    state.deckId = "";
    try {
      localStorage.removeItem(`mnemo.deck.${state.learner}`);
    } catch {}
    await loadBackups();
    await loadDashboard({ quiet: true });
    $("import-form").reset();
  });
});
