import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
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
