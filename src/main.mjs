// main.mjs — оркестратор: задачи -> генерация -> гейты -> публикация -> state.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runGates, fitLength, wordNumbers } from "./format.mjs";
import { assemble } from "./render.mjs";
import { sleep, getExpertises, getTgPost, getNewVideos, gatherNews, getBloggerNews, getResearch, getResearchAnalog, stripLinks } from "./sources.mjs";
import { buildSystem, taskPrompt, rewritePrompt, repairPrompt, callModel } from "./prompts.mjs";
import { shouldSkipTask, skipTask } from "./stall.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const readJson = (f, def) => { try { return JSON.parse(read(f)); } catch { return def; } };
const log = (...a) => console.log(new Date().toISOString(), ...a);

const LINK_OK = /^(?:https?:\/\/)?(?:t\.me\/|youtu\.be\/|(?:www\.)?youtube\.com\/|europepmc\.org\/|doi\.org\/|myach43\.github\.io(?:[\/?#]|$)|news\.google\.com\/)/i;

// Тестовый прогон: всё уходит только владельцу, канал не трогаем на уровне отправки.
const DRY = process.env.DRY_RUN === "1";
const OWNER_ID = String(process.env.OWNER_CHAT_ID || "");
function guardChat(chatId) {
  if (!DRY) return;
  if (!OWNER_ID) throw new Error("DRY_RUN=1, но OWNER_CHAT_ID не задан — отправку запрещаю");
  if (String(chatId) !== OWNER_ID) throw new Error("DRY_RUN=1: отправка в " + chatId + " запрещена, только владельцу");
}

function numsOf(s) {
  const out = new Set(wordNumbers(s));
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
const APP_TG = "https://t.me/gym_diary_43_bot?startapp=channel";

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
  guardChat(chatId);
  const payload = { chat_id: chatId, text };
  if (html) { payload.parse_mode = "HTML"; payload.link_preview_options = { is_disabled: true }; }
  if (keyboard) payload.reply_markup = keyboard;
  return tgCall(token, "sendMessage", payload);
}

// Rich-сообщение: своя разметка (markdown), 32 768 символов, списки и таблицы.
async function tgSendRich(token, chatId, markdown, keyboard) {
  guardChat(chatId);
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
  state.seen_research = state.seen_research || [];
  state.stats = state.stats || {};
  state.stats.tg = state.stats.tg || { rich_ok: 0, html_fallback: 0, no_button: 0 };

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
  // В тестовом прогоне state не пишем: боевые недели и дедуп не должны сдвигаться.
  const save = () => {
    if (!dirty) return;
    // В тесте пишем копию, чтобы проверить саму запись, но не сдвинуть боевой state.
    if (DRY) {
      fs.writeFileSync(path.join(ROOT, "state.dry.json"), JSON.stringify(state, null, 2) + "\n");
      log("DRY_RUN: записал state.dry.json, боевой state.json не трогаю");
      return;
    }
    fs.writeFileSync(path.join(ROOT, "state.json"), JSON.stringify(state, null, 2) + "\n");
  };
  const notify = async (text) => {
    if (!owner) return;
    try { for (let i = 0; i < text.length; i += 3900) await tgSend(token, owner, text.slice(i, i + 3900), false); }
    catch (e) { log("не удалось написать владельцу:", e.message); }
  };

  // Время МСК (UTC+3). FAKE_NOW — для проверки расписания без ожидания нужного дня.
  const fake = process.env.FAKE_NOW ? new Date(process.env.FAKE_NOW) : null;
  if (fake && !Number.isFinite(fake.getTime())) { log("FAKE_NOW не разобрал:", process.env.FAKE_NOW); process.exit(1); }
  const m = new Date((fake ? fake.getTime() : Date.now()) + 3 * 3600 * 1000);
  const hh = m.getUTCHours(), mm = m.getUTCMinutes(), day = (m.getUTCDay() + 6) % 7; // Пн=0
  const weekKey = new Date(m.getTime() - day * 86400000).toISOString().slice(0, 10);
  if (DRY) log("DRY_RUN: режим теста, канал не трогаем. Время МСК:", m.toISOString().slice(0, 16).replace("T", " "));

  const known = ["auto", "expertise", "video", "digest", "feature", "tip", "bloggers", "research"];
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

  // --- Пульс: если публикаций нет дольше трёх с половиной суток — сказать владельцу (не чаще раза в сутки) ---
  // Нормальный разрыв — с пятницы 19:00 до понедельника 19:00 (3 суток), поэтому порог в 2 суток
  // ложно срабатывал в воскресенье вечером и выглядел как «бот сдох».
  const DAY = 86400000;
  if (!state.last_publish_at) { state.last_publish_at = new Date().toISOString(); dirty = true; }
  const sincePub = Date.now() - Date.parse(state.last_publish_at);
  const sinceAlert = state.last_alert_at ? Date.now() - Date.parse(state.last_alert_at) : Infinity;
  if (sincePub > 3.5 * DAY && sinceAlert > DAY) {
    state.last_alert_at = new Date().toISOString(); dirty = true;
    const days = Math.floor(sincePub / DAY);
    log("пульс: публикаций нет " + days + " дн.");
    await notify("Пульс канала: публикаций нет уже " + days + " дн. Последняя — " + String(state.last_publish_at).slice(0, 16).replace("T", " ") + " UTC. Похоже, слоты не выходят — стоит заглянуть в Actions.");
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
      checkNumbers: true, spoilerCheck: true, emojiMax: 1, lenMin: 50, lenMax: 500,
      videoKey: v.key, published: v.e.published, videoId: v.e.videoId,
    };
  };
  // Анонс ролика из ЖЖГИСЬ: это видео, а не экспертиза (владелец, 05.12.2026).
  const mkZhVideo = (p) => ({
    type: "video", key: "zh:" + p.id, sourceText: stripLinks(p.text), date: p.date,
    link: "t.me/zhzhgiss/" + p.id, authorForm: zhForm || undefined, weekSlot: "video",
    mustInclude: "вышло новое видео",
    channel: "ЖЖГИСЬ", person: zhForm || "Никита",
    title: (stripLinks(p.text).split("\n").map((l) => l.trim()).filter(Boolean)[0] || "Новое видео").slice(0, 200),
    description: stripLinks(p.text).slice(0, 600),
    numbers: numsOf(p.text + " " + p.date),
    checkNumbers: true, spoilerCheck: true, emojiMax: 1, lenMin: 50, lenMax: 500,
    videoKey: "zh", published: p.date, videoId: String(p.id),
  });
  const mkResearch = async (extraQuery) => {
    const base = cfg.research_queries || [];
    const queries = extraQuery ? [{ q: extraQuery, must: [] }, ...base] : base;
    const r = await getResearch(state, queries);
    if (!r.paper) { log("исследование не нашлось"); return null; }
    const p = r.paper;
    const analog = await getResearchAnalog(p);
    log("исследование:", p.key, "| аналог:", analog ? analog.key : "нет", "| окно", p.windowDays, "дн.");
    return {
      type: "research", key: "research:" + p.key, paper: p, analog,
      link: p.url, weekSlot: "sunday",
      numbers: union(
        numsOf(p.title + " " + p.abstract + " " + p.date),
        numsOf(analog ? analog.title + " " + analog.abstract + " " + analog.date : "")
      ),
      checkNumbers: true, emojiMax: 1, lenMin: 1200, lenMax: 2600,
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
  // Воскресенье 19:00 — исследования и разборы ЖЖГИСЬ одной рубрикой, добор в понедельник.
  const sundayDue = (day === 6 && hh >= 19) || day === 0;

  // Посты ЖЖГИСЬ тянем один раз за запуск: они нужны и рубрике, и видео-пулу.
  let zhCache = null;
  const zh = async () => {
    if (zhCache) return zhCache;
    const r = await getExpertises(state);
    if (r.bootstrap) { state.last_tg_id = r.bootstrap; dirty = true; log("первый запуск ЖЖГИСЬ: last_tg_id=" + r.bootstrap); }
    zhCache = r;
    return zhCache;
  };

  // --- Выбор одной задачи. Приоритет: воскресная рубрика > видео > блогеры > дайджест > функция > пятница ---
  let task = null;

  const sundayOpen = manual
    ? (mode === "research" || mode === "expertise")
    : (sundayDue && state.weeks.sunday !== weekKey);
  if (!task && sundayOpen) {
    if (mode === "research") {
      task = await mkResearch(topic);
      if (!task) await notify("Исследований по запросам не нашлось (окно до 365 дней). Рубрика не вышла.");
    } else if (mode === "expertise") {
      const linkMatch = /t\.me\/zhzhgiss\/(\d+)/.exec(topic);
      if (linkMatch) {
        const p = await getTgPost(linkMatch[1]);
        if (p && p.text) task = mkExpertise(p);
        else await notify("Не нашёл текст поста " + linkMatch[1]);
      } else {
        const r = await zh();
        if (r.posts.length) task = mkExpertise(r.posts[0]);
        else await notify("Новых разборов ЖЖГИСЬ нет (анонсы роликов уходят в рубрику видео).");
      }
    } else if (!manual) {
      // Исследования — главная часть рубрики; разбор ЖЖГИСЬ, если науки не нашлось.
      task = await mkResearch("");
      if (!task) {
        const r = await zh();
        if (r.posts.length) task = mkExpertise(r.posts[0]);
        else log("воскресная рубрика: ни исследований, ни разборов");
      }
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
    // Анонсы роликов ЖЖГИСЬ идут в ту же рубрику видео, а не в экспертизу.
    if (!task && slotFree) {
      const z = await zh();
      const seenZh = state.last_video_id.zh ? Number(state.last_video_id.zh.id) || 0 : 0;
      for (const p of z.videos) {
        if (p.id <= seenZh) continue;
        if (zhForm && !people.includes(zhForm)) { log("нет в people.md: " + zhForm); break; }
        task = mkZhVideo(p); break;
      }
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

  // --- Генерация: генерация -> переписывание -> один ремонт. Не больше трёх вызовов. ---
  log("задача:", task.type, task.key);
  const system = buildSystem(content, task.type);

  // Сборка + гейты одним шагом: после ремонта проверяем заново.
  const build = (draft) => {
    const out = assemble(draft, task, cfg);
    const linkErrors = out.links.filter((l) => !LINK_OK.test(l)).map((l) => "ссылка вне белого списка: " + l);
    // Страховка: если ссылки не подставились, пост выйдет без источника — это блокер.
    if (task.type === "bloggers" && out.links.length < task.items.length)
      linkErrors.push("ссылки подставились не во всех пунктах (" + out.links.length + " из " + task.items.length + ")");
    if (task.type === "research" && out.links.length === 0)
      linkErrors.push("ни одна ссылка на исследование не подставилась");
    const gate = runGates(draft, out.final, task, people);
    return { ...out, len: gate.len, errors: [...gate.errors, ...linkErrors] };
  };

  let draft, built;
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
    built = build(draft);

    // Если единственная беда — «длина чуть больше потолка», подрезаем хвост
    // и пересобираем: пост не должен теряться из-за пары знаков.
    const fitIfLong = (d, b) => {
      if (!b.errors.some((e) => e.startsWith("длина ")) || b.len <= task.lenMax) return [d, b];
      const fitted = fitLength(d, task);
      if (fitted === d) return [d, b];
      const b2 = build(fitted);
      return b2.errors.length < b.errors.length ? [fitted, b2] : [d, b];
    };
    [draft, built] = fitIfLong(draft, built);

    // Третий и последний вызов — ремонт по списку ошибок гейтов.
    if (built.errors.length) {
      log("гейты: " + built.errors.length + " ошибок, пробую ремонт");
      await sleep(50000);
      const fixed = await callModel([
        { role: "system", content: system },
        { role: "user", content: repairPrompt(draft, built.errors) },
      ]);
      const second = build(fixed);
      if (second.errors.length <= built.errors.length) { draft = fixed; built = second; }
      [draft, built] = fitIfLong(draft, built);
    }
  } catch (err) {
    log("модель недоступна:", err.message);
    save();
    return; // state задачи не трогаем — повторится в следующем запуске
  }

  const { final, rich, links, errors, len } = built;
  if (DRY) log("ЧЕРНОВИК:\n" + draft + "\n--- RICH ---\n" + rich);

  function consume(t) {
    if (t.type === "expertise") state.last_tg_id = Math.max(state.last_tg_id, Number(t.key.split(":")[1]));
    else if (t.type === "video") {
      state.last_video_id[t.videoKey] = { id: t.videoId, published: t.published };
      // Видео — не чаще одного в неделю: закрываем слот, иначе следующий
      // проход через 20 минут возьмёт ролик другого канала.
      state.weeks.video = weekKey;
    } else if (t.type === "research") {
      const keys = [t.paper.key, t.analog && t.analog.key].filter(Boolean);
      state.seen_research = [...(state.seen_research || []), ...keys].slice(-200);
      state.weeks.sunday = weekKey;
    } else if (t.weekSlot) {
      state.weeks[t.weekSlot] = weekKey;
      if (t.type === "feature" && queue.length) state.queue_index = (state.queue_index + 1) % queue.length;
      if (t.type === "bloggers") state.seen_blogger = [...(state.seen_blogger || []), ...t.items.map((i) => i.key)].slice(-400);
    }
    dirty = true;
  }

  if (errors.length) {
    const n = (state.failures[task.key] || 0) + 1;
    state.failures[task.key] = n; dirty = true;
    log("гейты не пройдены: " + errors.join(" | "));
    const willSkip = shouldSkipTask(task, n);
    if (willSkip) { skipTask(state, task); dirty = true; }
    const pause = !willSkip && n >= 4;
    if (pause) {
      delete state.failures[task.key];
      state.cooldown_until = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
      dirty = true;
    }
    // Владельцу пишем коротко и не чаще раза в 6 часов: полный черновик на
    // каждый провал и отдельное сообщение о пропуске статьи давали спам.
    // Подробности остаются в логе запуска Actions.
    state.fail_notified = state.fail_notified || {};
    const lastNotify = Math.max(
      Date.parse(state.last_gate_notify_at || 0) || 0,
      Date.parse(state.fail_notified[task.key] || 0) || 0
    );
    if (pause || !(lastNotify && Date.now() - lastNotify < 6 * 3600 * 1000)) {
      const nowIso = new Date().toISOString();
      state.last_gate_notify_at = nowIso;
      state.fail_notified[task.key] = nowIso;
      dirty = true;
      const why = errors.join("; ");
      if (willSkip)
        await notify("Пост не прошёл гейты 2 раза (" + task.key + "): " + why + ". Пометил статью использованной и в следующий проход возьму другую. Слот не закрыт.");
      else if (pause)
        await notify("Пост 4 раза не прошёл гейты (" + task.key + "): " + why + ". Пауза 6 часов, слот не закрываю — попробую снова.");
      else
        await notify("Пост не прошёл гейты (" + task.key + "): " + why + ". Попробую ещё раз в следующем проходе.");
    }
    save();
    return;
  }

  // --- Публикация: rich, при отказе — обычный HTML, при отказе кнопки — без неё ---
  const kb = appKeyboard(task);
  const chat = DRY ? OWNER_ID : (cfg.channel_chat_id || "-1005699166415");
  const srcUrl = task.link || "";
  let sendPath = "";
  try {
    try {
      const res = await tgSendRich(token, chat, rich, kb);
      sendPath = "rich_ok";
      log("rich ок, message_id", res && res.message_id);
    } catch (eRich) {
      log("rich не прошёл (" + eRich.message + ") — пробую обычный HTML");
      try {
        await tgSend(token, chat, final, true, kb);
        sendPath = "html_fallback";
      } catch (eHtml) {
        if (!kb) throw eHtml;
        log("кнопка отклонена Telegram (" + eHtml.message + ") — повтор без неё");
        // Ссылка у экспертизы и видео живёт только в кнопке: без кнопки дописываем источник.
        const withSrc = srcUrl && (task.type === "expertise" || task.type === "video")
          ? final + "\n\nИсточник: " + srcUrl
          : final;
        await tgSend(token, chat, withSrc, true, null);
        sendPath = "no_button";
      }
    }
  } catch (err) {
    const n = (state.failures[task.key] || 0) + 1;
    state.failures[task.key] = n; dirty = true;
    if (n === 1) await notify("Ошибка публикации " + task.key + ": " + err.message + "\nЗадача повторится в следующем запуске.");
    save();
    return; // state задачи НЕ обновляем (по ТЗ)
  }

  // Пост ушёл. Сначала фиксируем факт в state и сразу пишем файл, и только потом
  // статистика и уведомления: если процесс упадёт дальше, дубля уже не будет.
  delete state.failures[task.key];
  state.last_publish_at = new Date().toISOString();
  delete state.last_alert_at;
  consume(task);
  save();

  // Каким путём ушёл пост: если rich не работает, это видно в статистике и в личке.
  state.stats.tg[sendPath] = (state.stats.tg[sendPath] || 0) + 1;
  save();
  if (sendPath !== "rich_ok") await notify("Пост ушёл не через rich (" + sendPath + "): " + task.key);
  log("опубликовано:", task.type, task.key, "длина", len, "путь", sendPath);
}

main().catch((err) => { log("Фатально:", err.message); process.exit(1); });
