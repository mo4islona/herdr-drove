import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Popup, Input } from "gpui-base";
import { theme } from "herdr";

const CHEVRON = "mods/workspace-chrome/chevron-down.svg";
const CHECK = "mods/workspace-chrome/check.svg";

export function logo(agent, size = 16) {
  const t = theme();
  return agent.tint ? svg(agent.icon).size(size).text_color(t.foreground) : image(agent.icon).size(size);
}

// One option per agent model; an agent without a model choice is one option.
export function reviewerOptions(list, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const options = list.flatMap((agent) => (agent.models.length ? agent.models : [null]).map((model) => ({ agent, model })));

  return options.filter(({ agent, model }) => {
    const text = `${agent.name} ${model?.name ?? "default model"}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

function trigger(id, open, content, onClick) {
  const t = theme();

  return h_flex().id(id).h(36).px(10).gap(8).items_center().rounded(8).cursor_pointer()
    .border_1().border_color(open ? t.accent : t.input).bg(t.background)
    .hover((s) => s.border_color(t.accent))
    .on_click(onClick)
    .children(content)
    .child(svg(CHEVRON).size(12).text_color(t.dim));
}

function panel(id, width, close) {
  const t = theme();

  return v_flex().id(id).w(width).mt(4).p(4).rounded(10).bg(t.popover).border_1().border_color(t.border).shadow_lg()
    .on_mouse_down_out((_e, cx) => close(cx));
}

function option(id, highlighted, selected, content, pick, height = 30) {
  const t = theme();

  return h_flex().id(id).h(height).px(8).gap(8).items_center().rounded(7).flex_none().cursor_pointer().text_size(12.8)
    .bg(highlighted ? t.hover : t.popover).hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); pick(cx); })
    .children(content)
    .when(selected, (el) => el.child(svg(CHECK).size(12).ml_auto().flex_none().text_color(t.accent)));
}

// The reviewer select: a search field over the models of every installed agent, grouped by agent.
export function reviewerSelect(view) {
  const t = theme();
  const open = view.menu === "reviewer";
  const agent = view.agent;
  const same = agent && agent.family !== null && agent.family === view.source.family;

  const current = agent
    ? [logo(agent), div().flex_1().truncate().text_size(12.8).child([agent.name, view.model?.name].filter(Boolean).join(" · "))]
    : [div().flex_1().text_size(12.8).text_color(t.dim).child("Checking installed agents…")];
  if (same) current.push(div().text_size(10.5).text_color(t.dim).child("same family"));

  const options = reviewerOptions(view.list, view.query);
  const rows = [];
  let row = 0;
  let highlightedRow = 0;

  options.forEach((o, i) => {
    if (o.agent !== options[i - 1]?.agent) {
      const sameFamily = o.agent.family !== null && o.agent.family === view.source.family;
      rows.push(h_flex().id(`grp-${o.agent.key}`).h(28).px(8).pt(4).gap(8).items_center().flex_none()
        .child(logo(o.agent, 14))
        .child(div().text_size(11.5).font_medium().text_color(t.muted).child(o.agent.name))
        .when(sameFamily, (el) => el.child(div().text_size(10.5).text_color(t.dim).child("same family"))));
      row++;
    }

    const highlighted = i === view.highlight;
    if (highlighted) highlightedRow = row;
    const selected = o.agent.key === agent?.key && (o.model?.id ?? null) === (view.model?.id ?? null);
    rows.push(option(`opt-${o.agent.key}-${o.model?.id ?? "default"}`, highlighted, selected,
      [div().w(14), div().child(o.model?.name ?? "Default model")],
      (cx) => view.pickOption(o, cx)));
    row++;
  });
  if (open) view.listScroll.scroll_to_item(highlightedRow);

  const list = v_flex().id("rv-list").max_h(320).overflow_y_scrollbar().track_scroll(view.listScroll)
    .children(rows)
    .when(options.length === 0, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child("No match")));


  return Popup.new("rv-popup", trigger("rv-trigger", open, current, (_e, cx) => view.toggleMenu("reviewer", cx)))
    .anchor("top_left")
    .when(open, (p) => p.content(panel("rv-panel", 440, (cx) => view.closeMenu(cx))
      .on_key_down((e, cx) => view.listKey(e, options, (o, cx) => view.pickOption(o, cx), cx))
      .child(searchField(view))
      .child(list)));
}

// The effort select: the levels the chosen model supports. With no options it is the Review dialog's select.
export function effortSelect(view, key = "effort", options = null) {
  const t = theme();
  const open = view.menu === key;
  const efforts = options?.efforts ?? view.model?.efforts ?? [];
  const current = options ? options.current : view.effort;
  const pick = options?.pick ?? ((e, cx) => { view.effort = e; view.closeMenu(cx); });

  const shown = [
    div().text_size(12.8).text_color(t.dim).child("Effort"),
    div().flex_1().text_size(12.8).child(current ?? "–"),
  ];

  return Popup.new(`${key}-popup`, trigger(`${key}-trigger`, open, shown, (_e, cx) => view.toggleMenu(key, cx)))
    .anchor("top_right")
    .when(open, (p) => p.content(panel(`${key}-panel`, 150, (cx) => view.closeMenu(cx))
      .children(efforts.map((e) => option(`${key}-${e}`, false, e === current, [div().child(e)], (cx) => pick(e, cx))))));
}

function searchField(view) {
  const t = theme();

  return h_flex().h(32).px(8).mb(4).items_center().rounded(7).border_1().border_color(t.input).bg(t.background)
    .child(Input.new(view.search).flex_1().text_size(12.8).text_color(t.foreground));
}

// `null` is the checked-out branch without a PR.
export function prOptions(view, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hasCurrent = (view.prs ?? []).some((p) => p.current);
  const options = [...(hasCurrent ? [] : [null]), ...(view.prs ?? [])];

  return options.filter((pr) => {
    const text = pr ? `#${pr.number} ${pr.title} ${pr.branch} ${pr.author}` : `current branch ${view.branch}`;
    return words.every((w) => text.toLowerCase().includes(w));
  });
}

function prLine(view, pr) {
  const t = theme();

  if (!pr) {
    return [
      div().flex_1().truncate().text_size(12.8).child(`Current branch ${view.branch || ""}`.trim()),
      div().text_size(10.5).text_color(t.dim).child("no PR"),
    ];
  }

  return [
    div().text_size(12.8).text_color(t.dim).child(`#${pr.number}`),
    div().flex_1().truncate().text_size(12.8).child(pr.title),
    ...(pr.draft ? [div().text_size(10.5).text_color(t.dim).child("draft")] : []),
    ...(pr.current ? [div().text_size(10.5).text_color(t.accent).child("current")] : []),
  ];
}

// The PR select: the PR of the checked-out branch by default, any open PR of the repo on demand.
export function prSelect(view) {
  const t = theme();
  const open = view.menu === "pr";

  let current = prLine(view, view.pr);
  if (view.prs === null) current = [div().flex_1().text_size(12.8).text_color(t.dim).child("Loading PRs…")];

  const options = prOptions(view, view.query);
  if (open) view.listScroll.scroll_to_item(view.highlight);

  const rows = options.map((pr, i) => option(`pr-${pr?.number ?? "branch"}`, i === view.highlight, pr === view.pr,
    [v_flex().flex_1().min_w(0).gap(1)
      .child(h_flex().gap(8).items_center().children(prLine(view, pr)))
      .child(div().truncate().text_size(11).text_color(t.dim)
        .child(pr ? `${pr.branch} · ${pr.author}` : "diff against the default branch"))],
    (cx) => view.pickPr(pr, cx), 44));

  const list = v_flex().id("pr-list").max_h(340).overflow_y_scrollbar().track_scroll(view.listScroll)
    .children(rows)
    .when(options.length === 0, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child("No match")));

  return Popup.new("pr-popup", trigger("pr-trigger", open, current, (_e, cx) => view.toggleMenu("pr", cx)))
    .anchor("top_left")
    .when(open, (p) => p.content(panel("pr-panel", 600, (cx) => view.closeMenu(cx))
      .on_key_down((e, cx) => view.listKey(e, options, (pr, cx) => view.pickPr(pr, cx), cx))
      .child(searchField(view))
      .child(list)));
}

/** True when two agent options name the same agent and model, or are both the tab's own agent. */
export function sameOption(a, b) {
  if (!a || !b) return false;
  if (a.tab || b.tab) return Boolean(a.tab && b.tab);
  return a.agent?.key === b.agent?.key && (a.model?.id ?? null) === (b.model?.id ?? null);
}

export function optionText(o) {
  return o.label ?? [o.agent?.name, o.model?.name].filter(Boolean).join(" · ");
}

// A select over the models of the installed agents, grouped by agent. `extra`: options shown first, such as the tab's own agent.
export function agentSelect(view, key, { list, current, extra = [], pick, width = 420 }) {
  const t = theme();
  const open = view.menu === key;
  const words = view.query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (o) => words.every((w) => optionText(o).toLowerCase().includes(w));
  const options = [...extra.filter(matches), ...reviewerOptions(list, view.query)];

  const shown = current
    ? [logo(current.agent, 15), div().flex_1().truncate().text_size(12.8).child(optionText(current))]
    : [div().flex_1().text_size(12.8).text_color(t.dim).child("Checking installed agents…")];

  const rows = [];
  let highlightedRow = 0;
  options.forEach((o, i) => {
    const grouped = !o.tab && o.agent !== options[i - 1]?.agent;
    if (grouped) {
      rows.push(h_flex().id(`${key}-grp-${o.agent.key}`).h(28).px(8).pt(4).gap(8).items_center().flex_none()
        .child(logo(o.agent, 14))
        .child(div().text_size(11.5).font_medium().text_color(t.muted).child(o.agent.name)));
    }
    if (i === view.highlight) highlightedRow = rows.length;

    const content = o.tab
      ? [logo(o.agent, 14), div().child(optionText(o))]
      : [div().w(14), div().child(o.model?.name ?? "Default model")];
    rows.push(option(`${key}-opt-${o.tab ? "tab" : `${o.agent.key}-${o.model?.id ?? "default"}`}`, i === view.highlight,
      sameOption(o, current), content, (cx) => pick(o, cx)));
  });
  if (open) view.listScroll.scroll_to_item(highlightedRow);

  const body = v_flex().id(`${key}-list`).max_h(300).overflow_y_scrollbar().track_scroll(view.listScroll)
    .children(rows)
    .when(options.length === 0, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child("No match")));

  return Popup.new(`${key}-popup`, trigger(`${key}-trigger`, open, shown, (_e, cx) => view.toggleMenu(key, cx)))
    .anchor("top_left")
    .when(open, (p) => p.content(panel(`${key}-panel`, width, (cx) => view.closeMenu(cx))
      .on_key_down((e, cx) => view.listKey(e, options, pick, cx))
      .child(searchField(view))
      .child(body)));
}
