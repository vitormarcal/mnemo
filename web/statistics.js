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

  function calendar(data) {
    const section = panel("Calendário");
    section.id = "statistics-calendar";
    section.classList.add("statistics-calendar");
    const dayMillis = 86400000;
    const today = Date.parse(`${data.today}T00:00:00Z`);
    const currentYear = new Date(today).getUTCFullYear();
    const counts = new Map(
      Object.entries(data.reviews).map(([offset, count]) => [
        today + Number(offset) * dayMillis,
        number(count),
      ]),
    );
    const first = Math.min(today, ...counts.keys());
    const firstYear = new Date(first).getUTCFullYear();
    let year = currentYear;
    const navigation = element("div", "statistics-calendar-navigation");
    const previous = element("button", "text-button", "←");
    previous.type = "button";
    previous.setAttribute("aria-label", "Ano anterior");
    const yearLabel = element("strong");
    yearLabel.id = "statistics-calendar-year";
    yearLabel.setAttribute("aria-live", "polite");
    const next = element("button", "text-button", "→");
    next.type = "button";
    next.setAttribute("aria-label", "Próximo ano");
    navigation.append(previous, yearLabel, next);
    const summary = element("p", "statistics-caption");
    summary.id = "statistics-calendar-summary";
    const wrap = element("div", "statistics-calendar-scroll");
    const detail = element("p", "statistics-caption");
    detail.id = "statistics-calendar-detail";
    detail.setAttribute("role", "status");
    const legend = element("div", "statistics-calendar-legend");
    legend.append(element("span", "", "Menos"));
    for (let level = 0; level <= 4; level++) {
      const swatch = element("span", `calendar-level-${level}`);
      swatch.setAttribute("aria-hidden", "true");
      legend.append(swatch);
    }
    legend.append(element("span", "", "Mais"));
    section.append(navigation, summary, wrap, detail, legend);
    const dateLabel = new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "long",
      timeZone: "UTC",
    });
    function draw() {
      yearLabel.textContent = year;
      previous.disabled = year <= firstYear;
      next.disabled = year >= currentYear;
      const start = Date.UTC(year, 0, 1);
      const end = Date.UTC(year + 1, 0, 1);
      const weekday = new Date(start).getUTCDay();
      const cells = [];
      const peak = Math.max(
        1,
        ...Array.from(counts, ([day, count]) =>
          day >= start && day < end ? count : 0,
        ),
      );
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 980 148");
      svg.setAttribute("width", "980");
      svg.setAttribute("height", "148");
      svg.setAttribute("role", "group");
      svg.setAttribute("aria-label", `Calendário de revisões de ${year}`);
      function make(tag, attrs, text) {
        const node = document.createElementNS(svg.namespaceURI, tag);
        for (const [key, value] of Object.entries(attrs))
          node.setAttribute(key, value);
        if (text !== undefined) node.textContent = text;
        svg.append(node);
        return node;
      }
      ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].forEach(
        (label, index) => make("text", { x: 0, y: 38 + index * 17 }, label),
      );
      let total = 0;
      let studied = 0;
      for (let day = start, index = 0; day < end; day += dayMillis, index++) {
        const date = new Date(day);
        const column = Math.floor((index + weekday) / 7);
        const row = date.getUTCDay();
        if (date.getUTCDate() === 1) {
          make(
            "text",
            { x: 36 + column * 17, y: 15 },
            new Intl.DateTimeFormat("pt-BR", {
              month: "short",
              timeZone: "UTC",
            }).format(date),
          );
        }
        const count = counts.get(day) || 0;
        total += count;
        if (count) studied++;
        const future = day > today;
        const level = count ? Math.max(1, Math.ceil((4 * count) / peak)) : 0;
        const label = `${dateLabel.format(date)}: ${format(count)} ${count === 1 ? "revisão" : "revisões"}${future ? " (dia futuro)" : ""}`;
        const cell = make("rect", {
          x: 36 + column * 17,
          y: 26 + row * 17,
          width: 13,
          height: 13,
          rx: 2,
          class: `calendar-day calendar-level-${level}${future ? " calendar-future" : ""}`,
          "data-date": date.toISOString().slice(0, 10),
          "data-count": count,
          "aria-label": label,
          role: "img",
          tabindex: day === Math.min(today, end - dayMillis) ? 0 : -1,
        });
        const title = document.createElementNS(svg.namespaceURI, "title");
        title.textContent = label;
        cell.append(title);
        const show = () => {
          detail.textContent = label;
        };
        cell.addEventListener("mouseenter", show);
        cell.addEventListener("click", () => {
          cell.focus();
          show();
        });
        cell.addEventListener("focus", () => {
          for (const other of cells) other.setAttribute("tabindex", -1);
          cell.setAttribute("tabindex", 0);
          show();
        });
        cell.addEventListener("keydown", (event) => {
          const step = {
            ArrowLeft: -7,
            ArrowRight: 7,
            ArrowUp: -1,
            ArrowDown: 1,
          }[event.key];
          if (step === undefined) return;
          event.preventDefault();
          cells[Math.max(0, Math.min(cells.length - 1, index + step))].focus();
        });
        cells.push(cell);
      }
      summary.textContent = `${format(total)} ${total === 1 ? "revisão" : "revisões"} em ${format(studied)} ${studied === 1 ? "dia de estudo" : "dias de estudo"} em ${year}.`;
      detail.textContent =
        "Selecione um dia para ver as revisões. Use as setas do teclado para navegar.";
      wrap.replaceChildren(svg);
    }
    previous.addEventListener("click", () => {
      year--;
      draw();
    });
    next.addEventListener("click", () => {
      year++;
      draw();
    });
    draw();
    return section;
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
    root.append(summary, calendar(data.calendar));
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
