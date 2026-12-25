import { div, svg } from "gpui-kit";
import { h_flex, Input } from "gpui-base";
import { theme } from "herdr";

export function button(id, text, { primary = false, enabled = true } = {}, action) {
  const t = theme();

  return h_flex().id(id).h(32).px(14).items_center().rounded(8).flex_none()
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(action))
    .when(!enabled, (el) => el.opacity(0.45))
    .child(text);
}

export function label(text) {
  return div().pt(14).pb(6).text_size(11.5).text_color(theme().dim).child(text);
}

// A row of choices that shows all of them at once. `options`: [value, text] pairs.
export function segmented(id, options, current, pick) {
  const t = theme();

  return h_flex().id(id).p(2).gap(2).rounded(8).bg(t.background).border_1().border_color(t.input).flex_none().self_start()
    .children(options.map(([value, text]) => {
      const active = value === current;
      return div().id(`${id}-${value}`).h(28).px(11).flex().items_center().rounded(6).text_size(12.5).cursor_pointer()
        .when(active, (el) => el.bg(t.raised).text_color(t.foreground))
        .when(!active, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => pick(value, cx))
        .child(text);
    }));
}

// A whole number with − and + buttons; the field also takes typed digits.
export function stepper(id, state, value, { min, max }, set) {
  const t = theme();
  const step = (delta) => (_e, cx) => set(Math.min(max, Math.max(min, value + delta)), cx);
  const side = (key, icon, enabled, onClick) => div().id(`${id}-${key}`).w(30).h_full().flex().items_center().justify_center()
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick))
    .child(svg(icon).size(12).text_color(enabled ? t.foreground : t.dim));

  return h_flex().id(id).h(32).flex_none().self_start().items_center().rounded(8).overflow_hidden()
    .border_1().border_color(t.input).bg(t.background)
    .child(side("dec", "mods/workspace-chrome/minus.svg", value > min, step(-1)))
    .child(div().w(36).h_full().flex().items_center().justify_center().border_l(1).border_r(1).border_color(t.input)
      .child(Input.new(state).w(String(value).length * 8 + 2).text_size(13).text_color(t.foreground)))
    .child(side("inc", "mods/workspace-chrome/plus.svg", value < max, step(1)));
}

// An on/off switch with its text; a click anywhere on the row flips it.
export function toggle(id, on, text, flip) {
  const t = theme();

  return h_flex().id(id).h(28).gap(10).self_start().items_center().cursor_pointer()
    .on_click((_e, cx) => flip(!on, cx))
    .child(div().w(32).h(18).flex_none().rounded(9).p(2).flex().items_center()
      .bg(on ? t.accent : t.raised).when(on, (el) => el.justify_end())
      .child(div().size(14).rounded(7).bg(on ? t.accent_foreground : t.muted)))
    .child(div().text_size(13).text_color(on ? t.foreground : t.muted).child(text));
}
