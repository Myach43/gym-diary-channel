// render.mjs — сборка поста: модель -> HTML (для sendMessage) и rich-markdown (для sendRichMessage).
// Ссылки ставит скрипт: у экспертизы и видео — кнопкой, у дайджеста — в конце пункта,
// у блогеров — маркером внутри фразы, у исследований — по названию журнала.
import { convert, escapeHtml, toRichMarkdown, markerSpan } from "./format.mjs";

const absUrl = (u) => (String(u).startsWith("http") ? String(u) : "https://" + String(u));

// Границы предложения вокруг позиции idx. Точка считается концом, только если
// за ней пробел/конец строки: иначе «74,0» и «12.5» рвут фразу.
function sentenceBounds(text, idx) {
  let start = 0;
  for (let i = idx - 1; i >= 0; i--) {
    const ch = text[i];
    const next = text[i + 1] ?? " ";
    if ((ch === "." || ch === "!" || ch === "?") && /\s/.test(next)) { start = i + 1; break; }
    if (ch === "\n") { start = i + 1; break; }
  }
  let end = text.length;
  for (let i = idx; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1] ?? " ";
    if ((ch === "." || ch === "!" || ch === "?") && /\s/.test(next)) { end = i + 1; break; }
    if (ch === "\n") { end = i; break; }
  }
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return { start, end };
}

// Оборачиваем предложение с названием журнала в токен ссылки.
function wrapAt(text, idx, url, links) {
  const { start, end } = sentenceBounds(text, idx);
  const label = text.slice(start, end).trim();
  if (!label) return text;
  const token = "\u0001L" + links.length + "\u0001";
  links.push({ url, label });
  return text.slice(0, start) + token + text.slice(end);
}

// Модель часто не называет журнал нового исследования. Тогда вставляем
// короткое предложение об источнике после абзаца о выборке — ссылка внутри фразы.
function insertMainSource(text, paper, links) {
  const quote = paper.journal ? "«" + paper.journal + "»" : "научном журнале";
  const token = "\u0001L" + links.length + "\u0001";
  links.push({ url: paper.url, label: "Исследование вышло в журнале " + quote });

  const m = /(?:участник|человек|людей|пациент|добровольц|испытуем|мужчин|женщин)/i.exec(text);
  let at = text.length;
  if (m) {
    const p = text.indexOf("\n\n", m.index);
    if (p >= 0) at = p;
  }
  if (at >= text.length) return text.replace(/\s+$/, "") + "\n\n" + token + ".";
  return text.slice(0, at) + " " + token + "." + text.slice(at);
}

export function extractLinks(raw, t) {
  let text = String(raw);
  const links = [];

  if (t.type === "research") {
    // Маркеры модели в исследованиях больше не используем: они встают не туда.
    text = text.replace(/\[\[\/?\d+\]\]/g, "");
    if (t.paper && t.paper.url) {
      const idx = t.paper.journal ? text.toLowerCase().indexOf(t.paper.journal.toLowerCase()) : -1;
      if (idx >= 0) text = wrapAt(text, idx, t.paper.url, links);
      else text = insertMainSource(text, t.paper, links);
    }
    if (t.analog && t.analog.url && t.analog.journal) {
      const idx = text.toLowerCase().indexOf(t.analog.journal.toLowerCase());
      if (idx >= 0) text = wrapAt(text, idx, t.analog.url, links);
    }
    return { text, links };
  }

  // Блогеры: маркер [[n]] внутри пункта, форма любая (см. markerSpan).
  const numbers = t.type === "bloggers" ? t.items.map((_, i) => i + 1) : [];
  for (const n of numbers) {
    const it = t.items[n - 1];
    const url = it ? (it.link || it.url) : "";
    if (!url) continue;
    const span = markerSpan(text, n);
    if (!span) continue;
    const label = String(span.label).replace(/\*\*/g, "").replace(/\[\[\/?\d+\]\]/g, "").trim();
    if (!label) {
      text = text.slice(0, span.from) + text.slice(span.to);
      continue;
    }
    const token = "\u0001L" + links.length + "\u0001";
    links.push({ url, label });
    text = text.slice(0, span.from) + token + text.slice(span.to);
  }

  text = text.replace(/\[\[\/?\d+\]\]/g, "");
  return { text, links };
}

function fillTokens(html, links, mode) {
  return String(html).replace(/\u0001L(\d+)\u0001/g, (_, i) => {
    const l = links[Number(i)];
    if (!l) return "";
    return mode === "html"
      ? '<a href="' + escapeHtml(absUrl(l.url)) + '">' + escapeHtml(l.label) + "</a>"
      : "[" + l.label + "](" + absUrl(l.url) + ")";
  });
}

export function assemble(raw, t) {
  const ex = extractLinks(raw, t);
  let final = convert(ex.text).html;
  let rich = toRichMarkdown(ex.text, t);
  const links = [];
  const labelOf = (it) => (it.source || "источник");

  // Ссылка на разбор ЖЖГИСЬ и на видео живёт в кнопке, в тексте её нет.
  if (t.type === "expertise" || t.type === "video") links.push(t.link);
  // Дайджест: ссылка в конце пункта, как и раньше.
  else if (t.type === "digest") {
    let i = 0;
    final = final.split("\n").map((l) => {
      if (l.trim().startsWith("•") && i < t.items.length) {
        const it = t.items[i++];
        const url = it.link || it.url;
        links.push(url);
        return l + ' — <a href="' + escapeHtml(absUrl(url)) + '">' + escapeHtml(labelOf(it)) + "</a>";
      }
      return l;
    }).join("\n");

    let j = 0;
    rich = rich.split("\n").map((l) => {
      if (l.trim().startsWith("- ") && j < t.items.length) {
        const it = t.items[j++];
        return l + " — [" + labelOf(it) + "](" + absUrl(it.link || it.url) + ")";
      }
      return l;
    }).join("\n");
  }
  // Блогеры и исследования: ссылки внутри фразы.
  else {
    final = fillTokens(final, ex.links, "html");
    rich = fillTokens(rich, ex.links, "rich");
    for (const l of ex.links) links.push(l.url);
  }

  // Функция и совет идут без ссылки на приложение (владелец, 05.12.2026).
  return { final, rich, links: [...new Set(links.filter(Boolean))] };
}
