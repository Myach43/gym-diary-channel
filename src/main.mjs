// main.mjs — оркестратор: задачи -> генерация -> гейты -> публикация -> state.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { convert, runGates, escapeHtml, toRichMarkdown } from "./format.mjs";
import { sleep, getExpertises, getTgPost, getNewVideos, gatherNews, getBloggerNews, stripLinks } from "./sources.mjs";
import { buildSystem, taskPrompt, rewritePrompt, callModel } from "./prompts.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const readJson = (f, def) => { try { return JSON.parse(read(f)); } catch { return def; } };
const log = (...a) => console.log(new Date().toISOString(), ...a);

const LINK_OK = /^(?:https?:\/\/)?(?:t\.me\/|youtu\.be\/|(?:www\.)?youtube\.com\/|myach43\.github\.io(?:[\/?#]|$)|news\.google\.com\/)/i;

function numsOf(s) {
  const out = new Set();
  for (const n of String(s).match(/\d+(?:[.,]\d+)?/g) || []) {
    const k = n.replace(",", ".");
    out.add(k);
    if (/^\d+$/.test(k)) out.add(String(Number(k)));
  }
  return out;
}
const small = () => new Set(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
const union = (...sets) => new Set([...sets].flatMap((s) => [...s]));

// Кнопка под постом вместо голой ссылки в тексте.
// Цвета: primary (синяя) | success (зелёная) | danger (красная) | без поля — обычная.
// Владелец: синяя «Открыть дневник» только у функций (ведёт в бота приложения),
// красная «Экспертиза» у разборов, у видео — обычная «Смотреть».
const APP_TG = "https://t.me/gym_diary_43_bot";

function appKeyboard(task) {
  const href = (u) => (u.startsWith("http") ? u : "https://" + u);
  if (task.type === "feature") {
    return { inline_keyboard: [[{ text: "Открыть дневник", url: APP_TG, style: "primary" }]] };
  }
  if (task.type === "expertise" && task.link) {
    return { inline_keyboard: [[{ text: "Экспертиза", url: href(task.link), style: "danger" }]] };
  }
  if (task.type === "video" && task.link) {
    return { inline_keyboard: [[{ text: "Смотреть", url: href(task.link) }]] };
  }
  return null;
}

async function tgCall(token, method, payload) {
  const res = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) throw new Error("Telegram: " + (j.description || "HTTP " + res.status));
  return j.result;
}

async function tgSend(token, chatId, text, html, keyboard) {
  const payload = { chat_id: chatId, text };
  if (html) { payload.parse_mode = "HTML"; payload.link_preview_options = { is_disabled: true }; }
  if (keyboard) payload.reply_markup = keyboard;
  return tgCall(token, "sendMessage", payload);
}

// Rich-сообщение: своя разметка (markdown), 32 768 символов, списки и таблицы.
async function tgSendRich(token, chatId, markdown, keyboard) {
  const payload = { chat_id: chatId, rich_message: { markdown } };
  if (keyboard) payload.reply_markup = keyboard;
  return tgCall(token, "sendRichMessage", payload);
}

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN || "";
  const owner = process.env.OWNER_CHAT_ID || "";
  if (!token) { log("Нет секрета TELEGRAM_BOT_TOKEN — выходим."); process.exit(1); }

  const state = readJson("state.json", {});
  state.last_tg_id = state.last_tg_id || 0;
  state.last_video_id = state.last_video_id || {};
  state.yt_channel_ids = state.yt_channel_ids || {};
  state.queue_index = state.queue_index || 0;
  state.weeks = state.weeks || {};
  state.failures = state.failures || {};
  state.seen_blogger = state.seen_blogger || [];

  const cfg = readJson("sources.json", {});
  if (cfg.app_url && !LINK_OK.test(cfg.app_url)) { log("app_url вне белого списка — убираю"); delete cfg.app_url; }

  const content = {
    style: read("content/style.md"),
    rules: read("content/rules.md"),
    people: read("content/people.md"),
    features: read("content/features.md"),
  };
  const people = content.people.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim());
  const queue = read("content/queue.md").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim());
  const sections = content.features.split(/^## /m).slice(1).map((s) => ("## " + s).trim());
  const secTitle = (s) => s.split("\n")[0].slice(3).trim();

  let dirty = false;
  const save = () => { if (dirty) fs.writeFileSync(path.join(ROOT, "state.json"), JSON.stringify(state, null, 2) + "\n"); };
  const notify = async (text) => {
    if (!owner) return;
    try { for (let i = 0; i < text.length; i += 3900) await tgSend(token, owner, text.slice(i, i + 3900), false); }
    catch (e) { log("не удалось написать владельцу:", e.message); }
  };

  // Время МСК (UTC+3)
  const m = new Date(Date.now() + 3 * 3600 * 1000);
  const hh = m.getUTCHours(), mm = m.getUTCMinutes(), day = (m.getUTCDay() + 6) % 7; // Пн=0
  const weekKey = new Date(m.getTime() - day * 86400000).toISOString().slice(0, 10);

  const known = ["auto", "expertise", "video", "digest", "feature", "tip", "bloggers"];
  const rawMode = (process.env.MODE || "auto").trim().toLowerCase();
  const mode = known.includes(rawMode) ? rawMode : "auto";
  const topic = (process.env.TOPIC || "").trim();
  const manual = mode !== "auto";

  // Тихие часы: канал не трогаем с 22:00 до 09:05 МСК
  if (hh >= 22 || hh < 9 || (hh === 9 && mm < 5)) {
    log("тихие часы МСК — выходим");
    if (manual) await notify("Тихие часы МСК (22:00–09:00). Запусти днём.");
    return;
  }

  // --- Пульс: если публикаций нет двое суток — сказать владельцу (не чаще раза в сутки) ---
  const DAY = 86400000;
  if (!state.last_publish_at) { state.last_publish_at = new Date().toISOString(); dirty = true; }
  const sincePub = Date.now() - Date.parse(state.last_publish_at);
  const sinceAlert = state.last_alert_at ? Date.now() - Date.parse(state.last_alert_at) : Infinity;
  if (sincePub > 2 * DAY && sinceAlert > DAY) {
    state.last_alert_at = new Date().toISOString(); dirty = true;
    const days = Math.floor(sincePub / DAY);
    log("пульс: публикаций нет " + days + " дн.");
    await notify("Пульс канала: публикаций нет уже " + days + " дн. Последняя — " + String(state.last_publish_at).slice(0, 16).replace("T", " ") + " UTC. Стоит заглянуть в Actions.");
    save();
  }

  // --- Пауза после серии неудач: слот не закрываем, но и модель не дёргаем каждые 15 минут ---
  if (state.cooldown_until && Date.now() < Date.parse(state.cooldown_until)) {
    log("пауза после серии неудач до " + state.cooldown_until);
    save();
    return;
  }

  const zhForm = (cfg.zhzhgiss && cfg.zhzhgiss.person) || "";
  const mkExpertise = (p) => {
    const t = {
      type: "expertise", key: "tg:" + p.id, sourceText: stripLinks(p.text), date: p.date,
      link: "t.me/zhzhgiss/" + p.id, mustInclude: "ЖЖГИСЬ",
      numbers: union(numsOf(p.text), numsOf(p.date)),
      checkNumbers: true, noExclaim: true, emojiMax: 2, lenMin: 400, lenMax: 1200,
    };
    if (zhForm && people.includes(zhForm)) t.authorForm = zhForm;
    return t;
  };
  const mkVideo = (v) => {
    const title = stripLinks(v.e.title);
    const description = stripLinks(v.e.description);
    return {
      type: "video", key: "yt:" + v.e.videoId, sourceText: title + "\n" + description,
      link: v.url, authorForm: v.ch.person, weekSlot: "video",
      mustInclude: "вышло новое видео",
      channel: v.ch.channel, person: v.ch.person, title, description,
      numbers: numsOf(v.e.title + " " + v.e.description),
      checkNumbers: true, spoilerCheck: true, emojiMax: 1, lenMin: 50, lenMax: 350,
      videoKey: v.key, published: v.e.published, videoId: v.e.videoId,
    };
  };
  const mkDigest = async (extraQuery) => {
    const queries = extraQuery ? [extraQuery, ...(cfg.news_queries || [])] : (cfg.news_queries || []);
    const items = await gatherNews(queries, 5);
    if (items.length < 3) { log("мало новостей для дайджеста:", items.length); return null; }
    return {
      type: "digest", key: "digest:" + weekKey, items, weekSlot: "digest",
      numbers: union(numsOf(items.map((i) => i.title).join(" ")), small()),
      checkNumbers: true, emojiMax: 1, lenMin: 200, lenMax: 1800,
    };
  };
  // Числа из имён тоже разрешаем: иначе имя «22X22» само роняет пост на гейте чисел.
  const mkBloggers = (items) => ({
    type: "bloggers", key: "bloggers:" + weekKey, items, weekSlot: "bloggers",
    numbers: union(numsOf(items.map((i) => i.text).join(" ")), numsOf(items.map((i) => i.name).join(" ")), small()),
    checkNumbers: true, emojiMax: 1, lenMin: 300, lenMax: 1500,
  });
  const mkFeature = (sec) => ({
    type: "feature", key: "feature:" + weekKey, sourceText: sec, title: secTitle(sec), weekSlot: "feature",
    numbers: union(numsOf(content.features), small(), new Set(["30"])),
    checkNumbers: true, emojiMax: 2, lenMin: 400, lenMax: 1200,
    featureWords: secTitle(sec).split(/\s+/).filter((w) => w.length > 3),
  });
  const mkTip = () => ({
    type: "tip", key: "friday:" + weekKey, sourceText: content.features, weekSlot: "friday",
    numbers: union(numsOf(content.features), small(), new Set(["30"])),
    checkNumbers: true, emojiMax: 2, lenMin: 400, lenMax: 1200,
  });

  // Слот целится в 19:00 своего дня; если день пропущен — добирается весь следующий день.
  const digestDue = (day === 0 && hh >= 19) || day === 1;
  const bloggersDue = (day === 3 && hh >= 19) || day === 4;
  const featureDue = (day === 2 && hh >= 19) || day === 3;
  const fridayDue = (day === 4 && hh >= 19) || day === 5;

  // --- Выбор одной задачи. Приоритет: экспертиза > видео > блогеры > дайджест > функция > пятница ---
  let task = null;

  if (!manual || mode === "expertise") {
    const linkMatch = /t\.me\/zhzhgiss\/(\d+)/.exec(topic);
    if (manual && linkMatch) {
      const p = await getTgPost(linkMatch[1]);
      if (p && p.text) task = mkExpertise(p);
      else await notify("Не нашёл текст поста " + linkMatch[1]);
    } else {
      const r = await getExpertises(state);
      if (r.bootstrap) { state.last_tg_id = r.bootstrap; dirty = true; log("первый запуск: last_tg_id=" + r.bootstrap); }
      else if (r.posts.length) task = mkExpertise(r.posts[0]);
    }
  }

  if (!task && (!manual || mode === "video")) {
    let channels = cfg.youtube || [];
    if (manual && topic) channels = channels.filter((c) => c.handle.replace(/^@/, "").toLowerCase() === topic.replace(/^@/, "").toLowerCase());
    const r = await getNewVideos(state, channels);
    if (r.changed) dirty = true;
    // Видео — не больше одного в неделю. Если слот занят, просто сдвигаем отметку,
    // чтобы через неделю не вышел ролик недельной давности.
    const slotFree = manual ? mode === "video" : state.weeks.video !== weekKey;
    for (const v of r.fresh) {
      if (!slotFree) {
        state.last_video_id[v.key] = { id: v.e.videoId, published: v.e.published };
        dirty = true;
        continue;
      }
      if (!people.includes(v.ch.person)) { log("нет в people.md: " + v.ch.person); continue; }
      task = mkVideo(v); break;
    }
    if (manual && mode === "video" && !task) await notify("Новых видео нет (или имя блогера не добавлено в people.md).");
  }

  if (!task && ((!manual && bloggersDue) || mode === "bloggers") && state.weeks.bloggers !== weekKey) {
    const r = await getBloggerNews(state, cfg.bloggers || []);
    if (r.changed) dirty = true;
    if (r.items.length >= 3) task = mkBloggers(r.items);
    else {
      log("блогеры: мало свежих пунктов:", r.items.length);
      const fk = "bloggers:none:" + weekKey;
      if (!state.failures[fk]) {
        state.failures[fk] = 1; dirty = true;
        await notify("Мало свежих новостей блогеров (меньше 3 за неделю) — пост «Что у блогеров» пока не вышел.");
      }
    }
  }

  if (!task && ((!manual && digestDue) || mode === "digest") && state.weeks.digest !== weekKey)
    task = await mkDigest(manual ? topic : "");

  if (!task && ((!manual && featureDue) || mode === "feature") && state.weeks.feature !== weekKey) {
    let sec = null;
    if (manual && topic) sec = sections.find((s) => secTitle(s).toLowerCase().includes(topic.toLowerCase()));
    if (!sec && sections.length && queue.length) {
      const title = queue[state.queue_index % queue.length];
      sec = sections.find((s) => secTitle(s) === title) || sections[state.queue_index % sections.length];
    }
    if (sec) task = mkFeature(sec);
  }

  // Пятница — всегда совет из features.md. Мемов больше нет.
  if (!task && ((!manual && fridayDue) || mode === "tip") && state.weeks.friday !== weekKey)
    task = mkTip();

  if (!task) { save(); log("задач нет — выходим"); return; }

  // --- Генерация: два вызова, пауза 50 секунд ---
  log("задача:", task.type, task.key);
  const system = buildSystem(content, task.type);
  let draft;
  try {
    draft = await callModel([
      { role: "system", content: system },
      { role: "user", content: taskPrompt(task, content, people) },
    ]);
    await sleep(50000);
    draft = await callModel([
      { role: "system", content: system },
      { role: "user", content: rewritePrompt(draft) },
    ]);
  } catch (err) {
    log("модель недоступна:", err.message);
    save();
    return; // state задачи не трогаем — повторится в следующем запуске
  }

  // --- Сборка: ссылки добавляет скрипт, не модель ---
  const { final, rich, links } = assemble(draft, task, cfg);
  const linkErrors = links.filter((l) => !LINK_OK.test(l)).map((l) => "ссылка вне белого списка: " + l);
  const gate = runGates(draft, final, task, people);
  const errors = [...gate.errors, ...linkErrors];

  function consume(t) {
    if (t.type === "expertise") state.last_tg_id = Math.max(state.last_tg_id, Number(t.key.split(":")[1]));
    else if (t.type === "video") state.last_video_id[t.videoKey] = { id: t.videoId, published: t.published };
    else if (t.weekSlot) {
      state.weeks[t.weekSlot] = weekKey;
      if (t.type === "feature" && queue.length) state.queue_index = (state.queue_index + 1) % queue.length;
      if (t.type === "bloggers") state.seen_blogger = [...(state.seen_blogger || []), ...t.items.map((i) => i.key)].slice(-400);
    }
    dirty = true;
  }

  if (errors.length) {
    const n = (state.failures[task.key] || 0) + 1;
    state.failures[task.key] = n; dirty = true;
    // Черновик с ошибками присылаем один раз, чтобы не спамить четыре раза подряд.
    if (n === 1) await notify("Черновик не прошёл гейты (" + task.key + "):\n\n" + draft + "\n\nОшибки:\n" + errors.join("\n"));
    // После четырёх неудач — пауза, но слот НЕ закрываем: пост всё ещё нужен.
    if (n >= 4) {
      delete state.failures[task.key];
      state.cooldown_until = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
      dirty = true;
      await notify("4 неудачи подряд (" + task.key + "). Пауза 6 часов, слот не закрываю — попробую снова.");
    }
    save();
    return;
  }

  // --- Публикация: rich, при отказе — обычный HTML, при отказе кнопки — без неё ---
  const kb = appKeyboard(task, cfg);
  const chat = cfg.channel_chat_id || "-1005699166415";
  try {
    try {
      await tgSendRich(token, chat, rich, kb);
    } catch (eRich) {
      log("rich не прошёл (" + eRich.message + ") — пробую обычный HTML");
      try {
        await tgSend(token, chat, final, true, kb);
      } catch (eHtml) {
        if (!kb) throw eHtml;
        log("кнопка отклонена Telegram (" + eHtml.message + ") — повтор без неё");
        await tgSend(token, chat, final, true, null);
      }
    }
  } catch (err) {
    const n = (state.failures[task.key] || 0) + 1;
    state.failures[task.key] = n; dirty = true;
    if (n === 1) await notify("Ошибка публикации " + task.key + ": " + err.message + "\nЗадача повторится в следующем запуске.");
    save();
    return; // state задачи НЕ обновляем (по ТЗ)
  }

  delete state.failures[task.key];
  state.last_publish_at = new Date().toISOString();
  delete state.last_alert_at;
  consume(task);
  save();
  log("опубликовано:", task.type, task.key, "длина", gate.len);
}

function assemble(raw, t, cfg) {
  const { html } = convert(raw);
  let final = html;
  let rich = toRichMarkdown(raw, t);
  const links = [];
  const href = (u) => (u.startsWith("http") ? u : "https://" + u);
  const labelOf = (it) => t.type === "bloggers"
    ? ({ yt: "YouTube", tg: "Telegram", news: "Источник" }[it.kind] || "Источник")
    : (it.source || "источник");

  // Владелец: ссылка на разбор ЖЖГИСЬ ушла в красную кнопку, в тексте её нет.
  // Владелец (05.12.2026): у видео ссылка тоже уходит в кнопку «Смотреть».
  if (t.type === "expertise" || t.type === "video") { links.push(t.link); }
  // Посты про функцию и совет идут БЕЗ ссылки на приложение: владелец запретил
  // (05.12.2026). Ссылки остаются только там, где они несут смысл: видео
  // и пункты дайджеста/подборки.
  else if (t.type === "digest" || t.type === "bloggers") {
    let i = 0;
    final = final.split("\n").map((l) => {
      if (l.trim().startsWith("•") && i < t.items.length) {
        const it = t.items[i++];
        const url = it.link || it.url;
        links.push(url);
        return l + ' — <a href="' + escapeHtml(href(url)) + '">' + escapeHtml(labelOf(it)) + "</a>";
      }
      return l;
    }).join("\n");

    let j = 0;
    rich = rich.split("\n").map((l) => {
      if (l.trim().startsWith("- ") && j < t.items.length) {
        const it = t.items[j++];
        return l + " — [" + labelOf(it) + "](" + href(it.link || it.url) + ")";
      }
      return l;
    }).join("\n");
  }
  return { final, rich, links };
}

main().catch((err) => { log("Фатально:", err.message); process.exit(1); });
