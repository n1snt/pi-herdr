import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, focused, home, readTextFile, theme } from "herdr";

async function json(path) {
  try { return JSON.parse(await readTextFile(path)); } catch { return null; }
}

function duration(ms) {
  const minutes = Math.ceil(ms / 60000);
  return [Math.floor(minutes / 1440) + "d", Math.floor(minutes / 60) % 24 + "h", minutes % 60 + "m"]
    .filter(s => !s.startsWith("0")).join(" ") || "<1m";
}

function section(title, detail, t) {
  return h_flex().h(44).flex_none().items_center().gap(8).border_b(1).border_color(t.border)
    .child(div().font_bold().text_size(13).child(title))
    .child(div().text_color(t.dim).child(`/ ${detail}`));
}

function metric(label, count, color) {
  const value = String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return h_flex().flex_none().items_center().justify_between()
    .child(div().child(label)).child(div().text_color(color).child(value));
}

function quotaRow(limit, plan, width, t) {
  const label = limit.label ?? (limit.minutes === 10080 ? "Weekly" : limit.minutes % 60 ? `${limit.minutes}m` : `${limit.minutes / 60}h`);
  const left = Math.max(0, Math.min(100, Math.round(limit.left)));
  const color = left < 10 ? t.ansi1 : left < 25 ? t.ansi3 : t.ansi2;
  return v_flex().gap(8).flex_none().py(6)
    .child(h_flex().items_center().justify_between()
      .child(div().font_medium().child(`OpenAI${plan ? ` (${plan.toUpperCase()})` : ""}`))
      .child(div().text_color(t.ansi5).child(label.toUpperCase())))
    .child(div().h(9).bg(t.selected).child(div().h(9).w(Math.round(width * left / 100)).bg(color)))
    .child(h_flex().justify_between().text_size(11)
      .child(div().text_color(t.muted).child(`Reset: ${duration(limit.reset - Date.now())}`))
      .child(div().text_color(color).child(`${left}% left`)));
}

export default class Status extends View {
  init(_, cx) {
    this.width = 200;
    this.servers = [];
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(5000, tick => this.refresh(tick));
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async task => {
      try {
        const id = focused()?.terminal;
        const snapshot = /^t[a-zA-Z0-9]+$/.test(id) ? await json(`${home()}/.cache/pi-herdr/status-${id}.json`) : null;
        const live = snapshot && Math.abs(Date.now() - snapshot.at) < 15000;
        const servers = live && Array.isArray(snapshot.mcp) ? snapshot.mcp : [];
        if (focused()?.terminal !== id) return;
        this.terminal = id;
        this.live = live;
        this.pending = live && snapshot.pending;
        this.tokens = live && snapshot.tokens;
        this.harness = live && snapshot.harness;
        this.servers = servers;
        // Do not substitute another app's account for this terminal.
        this.quota = live ? snapshot.quota : undefined;
      } finally { this.loading = false; task.notify(); }
    });
  }

  render() {
    const t = theme();
    const body = v_flex().id("status-panel").size_full().min_h(0).overflow_y_scrollbar()
      .px(14).gap(10).text_size(12).text_color(t.foreground)
      .on_size_change(({ width }, cx) => { this.width = Math.max(0, width - 28); cx.notify(); });
    if (this.terminal !== focused()?.terminal) return body;
    if (!this.live) return body.child(section("PI", "NO ACTIVE SESSION", t));
    if (this.pending) body.child(section("PERMISSION", "ANSWER IN PI", t));
    if (this.tokens) {
      body.child(section("SESSION", "PI TOKENS", t))
        .child(metric("Input", this.tokens.input, t.ansi6))
        .child(metric("Output", this.tokens.output, t.ansi5));
    }
    if (this.harness) {
      const h = this.harness;
      const { input, cacheRead, cacheWrite } = this.tokens;
      const total = input + cacheRead + cacheWrite;
      const ratio = total ? Math.round(100 * cacheRead / total) + "%" : "—";
      const seconds = Math.floor(h.activeMs / 1000);
      body.child(section("ACTIVITY", "PI", t))
        .when(Number.isFinite(seconds), el => el.child(metric("Active since load", Math.floor(seconds / 60) + "m " + seconds % 60 + "s", t.foreground)))
        .child(metric("Model replies", h.calls, t.foreground))
        .child(metric("Tools (incl. nested)", h.tools + h.nested, t.foreground))
        .child(metric("Tool errors", h.errors, h.errors ? t.ansi1 : t.dim))
        .child(metric("Cache reuse", ratio, t.ansi6))
        .child(metric("Compactions", h.compactions, t.foreground))
        .child(metric("Reasoning drops", h.drops, h.drops ? t.ansi3 : t.dim));
      if (h.profile && (h.taskState !== "settled" || ["complex", "durable"].includes(h.profile)))
        body.child(metric("Task", h.profile + " · " + h.taskState, h.taskState === "blocked" ? t.ansi1 : t.foreground));
      if (h.verification) body.child(metric("Check evidence", h.verification, h.verification === "passed" ? t.ansi2 : t.ansi3));
      if (h.gaps) body.child(metric("Open criteria", h.gaps, t.ansi3));
      if (h.reserved) body.child(metric("Reminder", "used", t.dim));
      if (h.phase) body.child(metric("Mission", h.phase + " · " + h.repairs + " repairs", t.foreground));
    }
    body.child(section("MCP", "PI SESSION", t));
    for (const { name, state } of this.servers) {
      const color = state === "Connected" ? t.ansi2 : state === "Disabled" ? t.dim : t.ansi3;
      body.child(h_flex().items_center().gap(9).flex_none()
        .child(div().size(6).bg(color)).child(div().flex_1().min_w(0).truncate().child(name))
        .child(div().text_color(color).child(state)));
    }
    if (!this.servers.length) body.child(div().text_color(t.dim).child("No MCP servers reported"));
    const limits = this.quota?.limits.filter(l => l.reset > Date.now()) ?? [];
    body.child(section("QUOTA", limits.length ? "PI" : "OPENAI", t));
    for (const limit of limits) body.child(quotaRow(limit, this.quota.plan, this.width, t));
    body.child(div().text_color(t.dim).text_size(11).child(limits.length
      ? `Updated ${duration(Date.now() - this.quota.at)} ago` : "No current quota reported"));
    return body;
  }
}
