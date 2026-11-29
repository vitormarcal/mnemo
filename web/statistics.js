"use strict";

(() => {
  if (!isStatisticsPage) return;
  const number = (value) => Number(value || 0);
  const format = (value) =>
    new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(value);
  const percent = (passed, total) =>
    total ? `${format((100 * passed) / total)}%` : "—";
  const reviewTotal = (value) =>
    ["learn", "relearn", "young", "mature", "filtered"].reduce(
      (sum, key) => sum + number(value[key]),
      0,
    );
  const pastLabel = (day) =>
    day === 0 ? "Hoje" : day === -1 ? "Ontem" : `${Math.abs(day)} dias atrás`;
  const futureLabel = (day) =>
    day === 0
      ? "Hoje"
      : day === 1
        ? "Amanhã"
        : day < 0
          ? `${Math.abs(day)} dias em atraso`
          : `Em ${day} dias`;
  const time = (millis) =>
    millis < 60000
      ? `${format(millis / 1000)} s`
      : `${format(millis / 60000)} min`;
  let generation = 0;
  let controller;

  function panel(title) {
    const section = element("section", "statistics-panel");
    section.append(element("h2", "", title));
    return section;
  }

  function table(parent, headers, rows, caption) {
    const wrap = element("div", "statistics-table-wrap");
    const table = element("table", "statistics-table");
    if (caption) table.append(element("caption", "", caption));
    const head = element("thead");
    const tr = element("tr");
    for (const header of headers) {
      const cell = element("th", "", header);
      cell.scope = "col";
      tr.append(cell);
    }
    head.append(tr);
    const body = element("tbody");
    for (const row of rows) {
      const tr = element("tr");
      row.forEach((value, index) => {
        const cell = element(index ? "td" : "th", "", String(value));
        if (!index) cell.scope = "row";
        tr.append(cell);
      });
      body.append(tr);
    }
    table.append(head, body);
    wrap.append(table);
    parent.append(wrap);
  }

  function chart(
    title,
    points,
    { min, max, label, empty = "Sem dados neste período." } = {},
  ) {
    const section = panel(title);
    if (!points.some((point) => point.value > 0)) {
      section.append(element("p", "statistics-empty", empty));
      return section;
    }
    points.sort((a, b) => a.x - b.x);
    min ??= points[0].x;
    max ??= points.at(-1).x;
    const peak = Math.max(...points.map((point) => point.value), 1);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 600 190");
    svg.setAttribute("role", "img");
    svg.setAttribute(
      "aria-label",
      `${title}. Maior valor: ${format(peak)}. Os valores estão disponíveis em Ver dados.`,
    );
    const make = (tag, attrs, text) => {
      const node = document.createElementNS(svg.namespaceURI, tag);
      for (const [key, value] of Object.entries(attrs))
        node.setAttribute(key, value);
      if (text !== undefined) node.textContent = text;
      svg.append(node);
      return node;
    };
    make("line", {
      x1: 35,
      x2: 590,
      y1: 155,
      y2: 155,
      class: "statistics-axis",
    });
    make("text", { x: 28, y: 22, "text-anchor": "end" }, format(peak));
    make("text", { x: 28, y: 158, "text-anchor": "end" }, "0");
    const span = Math.max(1, max - min + 1);
    const width = Math.min(24, Math.max(0.5, 550 / span - 2));
    for (const point of points) {
      const height = (130 * point.value) / peak;
      const rect = make("rect", {
        x: 35 + (550 * (point.x - min + 0.5)) / span - width / 2,
        y: 155 - height,
        width,
        height,
        rx: Math.min(2, width / 2),
        class: "statistics-bar",
      });
      const tooltip = document.createElementNS(svg.namespaceURI, "title");
      tooltip.textContent = `${point.label}: ${format(point.value)}`;
      rect.append(tooltip);
    }
    make("text", { x: 35, y: 181 }, label ? label(min) : points[0].label);
    make(
      "text",
      { x: 590, y: 181, "text-anchor": "end" },
      label ? label(max) : points.at(-1).label,
    );
    section.append(svg);
    const details = element("details", "statistics-data");
    details.append(element("summary", "", "Ver dados"));
    table(
      details,
      ["Período", "Quantidade"],
      points.map((point) => [point.label, format(point.value)]),
    );
    section.append(details);
    return section;
  }

  function points(map, label, value = number) {
    return Object.entries(map || {}).map(([key, item]) => ({
      x: Number(key),
      value: value(item),
      label: label(Number(key)),
    }));
  }

  function render(data) {
    const g = data.graphs;
    const root = $("statistics-content");
    root.replaceChildren();
    const today = g.today;
    const summary = element("section", "statistics-summary");
    summary.setAttribute("aria-label", "Hoje");
    for (const [label, value, id] of [
      [
        "Respostas hoje",
        format(number(today.answer_count)),
        "statistics-today-count",
      ],
      [
        "Tempo hoje",
        time(number(today.answer_millis)),
        "statistics-today-time",
      ],
      [
        "Média por resposta",
        today.answer_count
          ? time(number(today.answer_millis) / number(today.answer_count))
          : "—",
        "statistics-today-average",
      ],
      [
        "Acerto hoje",
        percent(number(today.correct_count), number(today.answer_count)),
        "statistics-today-correct",
      ],
    ]) {
      const item = element("div");
      const strong = element("strong", "", value);
      strong.id = id;
      item.append(element("span", "", label), strong);
      summary.append(item);
    }
    root.append(summary);
    const grid = element("div", "statistics-grid");
    const history = points(g.reviews.count, pastLabel, reviewTotal).filter(
      (point) => !data.days || point.x >= -data.days,
    );
    grid.append(
      chart(
        "Histórico de revisões",
        history,
        data.days
          ? { min: -data.days, max: 0, label: pastLabel }
          : { max: 0, label: pastLabel },
      ),
    );
    const future = points(g.future_due.future_due, futureLabel).filter(
      (point) => point.x < 30,
    );
    const upcoming = chart("Previsão para os próximos 30 dias", future, {
      min: Math.min(0, ...future.map((p) => p.x)),
      max: 29,
      label: futureLabel,
      empty: "Nenhuma revisão agendada neste intervalo.",
    });
    upcoming.append(
      element(
        "p",
        "statistics-caption",
        "Novos cartões e limites diários podem alterar a fila de estudo.",
      ),
    );
    grid.append(upcoming);

    const counts = panel("Cartões");
    const categories = [
      ["newCards", "Novos"],
      ["learn", "Aprendizagem"],
      ["relearn", "Reaprendizagem"],
      ["young", "Jovens"],
      ["mature", "Maduros"],
      ["suspended", "Suspensos"],
      ["buried", "Enterrados"],
    ];
    const values = g.card_counts.excluding_inactive;
    const total = categories.reduce(
      (sum, [key]) => sum + number(values[key]),
      0,
    );
    counts.append(
      element(
        "p",
        "statistics-caption",
        `${format(total)} cartões no baralho selecionado e seus sub-baralhos`,
      ),
    );
    for (const [key, label] of categories) {
      const row = element("div", "statistics-distribution");
      const progress = element("progress");
      progress.max = Math.max(1, total);
      progress.value = number(values[key]);
      progress.setAttribute("aria-label", label);
      row.append(
        element("span", "", label),
        progress,
        element("strong", "", format(number(values[key]))),
      );
      counts.append(row);
    }
    grid.append(counts);

    const buttons = panel("Avaliações");
    const range = {
      30: "one_month",
      90: "three_months",
      365: "one_year",
      0: "all_time",
    }[data.days];
    const ratings = g.buttons[range];
    table(
      buttons,
      ["Resposta", "Aprendizagem", "Jovens", "Maduros"],
      ["Errei", "Difícil", "Bom", "Fácil"].map((label, index) => [
        label,
        ...["learning", "young", "mature"].map((key) =>
          format(number(ratings[key][index])),
        ),
      ]),
    );
    grid.append(buttons);

    const retention = panel("Retenção das revisões");
    retention.append(
      element(
        "p",
        "statistics-caption",
        "Acertos e erros de revisão contabilizados pelo Anki, separados da aprendizagem.",
      ),
    );
    table(
      retention,
      ["Período", "Acertos", "Erros", "Retenção"],
      [
        ["today", "Hoje"],
        ["yesterday", "Ontem"],
        ["week", "Semana"],
        ["month", "Mês"],
        ["year", "Ano"],
        ["all_time", "Total"],
      ].map(([key, label]) => {
        const row = g.true_retention[key];
        const passed = number(row.young_passed) + number(row.mature_passed);
        const failed = number(row.young_failed) + number(row.mature_failed);
        return [
          label,
          format(passed),
          format(failed),
          percent(passed, passed + failed),
        ];
      }),
    );
    grid.append(retention);
    grid.append(
      chart(
        "Intervalos dos cartões",
        points(g.intervals.intervals, (day) => `${format(day)} dias`),
      ),
    );
    grid.append(
      chart(
        "Cartões adicionados",
        points(g.added.added, pastLabel).filter(
          (point) => !data.days || point.x >= -data.days,
        ),
        data.days
          ? { min: -data.days, max: 0, label: pastLabel }
          : { max: 0, label: pastLabel },
      ),
    );
    grid.append(
      chart(
        "Respostas por horário",
        g.hours[range].map((hour, index) => ({
          x: index,
          value: number(hour.total),
          label: `${index}h`,
        })),
        { min: 0, max: 23 },
      ),
    );
    if (g.fsrs) {
      const fsrs = panel("Memória estimada pelo FSRS");
      table(
        fsrs,
        ["Indicador", "Valor"],
        [
          [
            "Probabilidade média de lembrar",
            `${format(100 * number(g.retrievability.average))}%`,
          ],
          ["Dificuldade média", format(number(g.difficulty.average))],
        ],
      );
      grid.append(
        fsrs,
        chart(
          "Estabilidade dos cartões",
          points(g.stability.intervals, (day) => `${format(day)} dias`),
        ),
      );
    } else {
      grid.append(
        chart(
          "Facilidade dos cartões",
          points(g.eases.eases, (value) => `${format(value)}%`),
        ),
      );
    }
    root.append(grid);
  }

  async function load() {
    if (!state.data) return;
    const token = ++generation;
    controller?.abort();
    controller = new AbortController();
    const learner = state.learner;
    const deck = state.deckId;
    const days = Number($("statistics-period").value);
    const query = new URLSearchParams({ days: String(days) });
    if (deck) query.set("deck_id", deck);
    notice("statistics-error", "");
    $("statistics-loading").hidden = false;
    $("statistics-content").hidden = true;
    $("statistics-content").setAttribute("aria-busy", "true");
    try {
      const data = await request(`/statistics?${query}`, {
        signal: controller.signal,
        timeout: 30000,
      });
      if (
        token !== generation ||
        learner !== state.learner ||
        deck !== state.deckId
      )
        return;
      render(data);
      $("statistics-content").hidden = false;
    } catch (error) {
      if (token === generation) notice("statistics-error", error.message);
    } finally {
      if (token === generation) {
        $("statistics-loading").hidden = true;
        $("statistics-content").setAttribute("aria-busy", "false");
      }
    }
  }
  window.addEventListener("mnemo:statistics-refresh", load);
  $("statistics-period").addEventListener("change", load);
  $("statistics-refresh").addEventListener("click", load);
  if (state.data) load();
})();
