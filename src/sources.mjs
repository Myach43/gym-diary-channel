// sources.mjs — источники без ключей. Только разрешённые домены.
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WEEK_MS = 7 * 24 * 3600 * 1000;

// Сеть упала -> повтор через 60 секунд, максимум два раза (по ТЗ).
export async function fetchText(url, { tries = 3, waitMs = 60000, timeoutMs = 30000 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "ru,en;q=0.8" }, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
      if (res.status >= 500 || res.status === 429) throw new Error("HTTP " + res.status);
      if (!res.ok) { const e = new Error("HTTP " + res.status + " " + url); e.fatal = true; throw e; }
      return await res.text();
    } catch (err) {
      last = err;
      if (err.fatal || i === tries - 1) break;
      await sleep(waitMs);
    }
  }
  throw last;
}

// Вырезаем ссылки из источника ДО промпта + висячие огрызки («Все проверки в боте:», «▶️ ВК:»).
export function stripLinks(text) {
  let s = String(text || "");
  s = s.replace(/https?:\/\/\S+/gi, " ");
  s = s.replace(/\bwww\.\S+/gi, " ");
  s = s.replace(/\b(?:t\.me|youtu\.be|youtube\.com|vk\.com|vkvideo\.ru|telegram\.me)\/\S*/gi, " ");
  const SERVICE = /(?:youtube|ютуб|вк|vk|vkvideo|tiktok|тикток|telegram|телеграм|instagram|инстаграм)/gi;
  const lines = s.split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l) => {
      if (!/[\p{L}\p{N}]/u.test(l)) return false;
      if (!/[\p{L}\p{N}]/u.test(l.replace(SERVICE, ""))) return false;
      if (/[:：]$/.test(l)) return false; // строка-ярлык, обрывается на двоеточии
      const words = l.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
      if (words.length < 3 && !/\p{N}/u.test(l)) return false; // короткий огрызок без цифр
      return true;
    });
  return lines.join("\n").replace(/\n{2,}/g, "\n").trim();
}

export function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

export function htmlToText(h) {
  return decodeEntities(
    String(h)
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
      .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "$1")
      .replace(/<[^>]+>/g, "")
  ).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function divContent(chunk, start) {
  const re = /<\/?div\b/g;
  re.lastIndex = start;
  let depth = 1, m;
  while ((m = re.exec(chunk))) {
    depth += m[0] === "<div" ? 1 : -1;
    if (depth === 0) return chunk.slice(start, m.index);
  }
  return chunk.slice(start);
}

// Регистронезависимо: Telegram может отдать data-post="IvanKrasavin/578" на запрос /s/ivankrasavin.
export function parseTgPage(html, channel = "zhzhgiss") {
  const posts = [];
  const want = String(channel).toLowerCase();
  const matches = [...String(html).matchAll(/data-post="([^"\/]+)\/(\d+)"/gi)];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (m[1].toLowerCase() !== want) continue;
    const id = Number(m[2]);
    // Кусок строго до следующего data-post, чтобы текст соседа не прилип к фото-посту.
    const start = m.index + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : html.length;
    const chunk = html.slice(start, end);
    let text = "";
    const tm = /class="[^"]*tgme_widget_message_text[^"]*"[^>]*>/.exec(chunk);
    if (tm) text = htmlToText(divContent(chunk, tm.index + tm[0].length));
    const dm = /datetime="([^"]+)"/.exec(chunk);
    posts.push({ id, text, date: dm ? dm[1] : "", link: "t.me/" + channel + "/" + id });
  }
  return posts;
}

const EXPERT_WORDS = ["лаборатор", "экспертиз", "проверил", "протокол", "состав", "белок", "батончик", "протеин", "калорий"];
export function isExpertise(text) {
  const low = String(text).toLowerCase();
  if (!low.trim()) return false;
  if (low.includes("промокод")) return false;
  let n = 0;
  for (const w of EXPERT_WORDS) if (low.includes(w)) n++;
  return n >= 2;
}

// Новые экспертизы. Первый запуск (last_tg_id=0) — только знакомство, без постов.
export async function getExpertises(state, maxPages = 3) {
  const all = new Map();
  let before = 0;
  for (let p = 0; p < maxPages; p++) {
    const url = before ? "https://t.me/s/zhzhgiss?before=" + before : "https://t.me/s/zhzhgiss";
    const html = await fetchText(url);
    const posts = parseTgPage(html);
    if (!posts.length) break;
    for (const post of posts) all.set(post.id, post);
    const minId = Math.min(...posts.map((x) => x.id));
    if (state.last_tg_id && minId <= state.last_tg_id) break;
    before = minId;
  }
  const maxId = all.size ? Math.max(...[...all.keys()]) : 0;
  if (!state.last_tg_id) return { bootstrap: maxId, posts: [] };
  const cutoff = Date.now() - WEEK_MS;
  const posts = [...all.values()]
    .filter((x) => x.id > state.last_tg_id && isExpertise(x.text) && (!x.date || Date.parse(x.date) >= cutoff))
    .sort((a, b) => a.id - b.id);
  return { bootstrap: 0, posts };
}

export async function getTgPost(id) {
  const html = await fetchText("https://t.me/zhzhgiss/" + id + "?embed=1&mode=tme");
  return parseTgPage(html).find((x) => x.id === Number(id)) || null;
}

export async function resolveChannelId(handle, state) {
  const key = handle.replace(/^@/, "");
  if (state.yt_channel_ids[key]) return state.yt_channel_ids[key];
  const html = await fetchText("https://www.youtube.com/@" + key);
  const m = /"channelId":"(UC[\w-]{22})"/.exec(html)
    || /"externalId":"(UC[\w-]{22})"/.exec(html)
    || /channel_id=(UC[\w-]{22})/.exec(html)
    || /\/channel\/(UC[\w-]{22})/.exec(html);
  if (!m) throw new Error("channelId не найден для @" + key);
  state.yt_channel_ids[key] = m[1];
  return m[1];
}

export function parseYouTubeRss(xml) {
  const out = [];
  const parts = xml.split("<entry>").slice(1);
  for (const p of parts) {
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(p);
    const title = /<title>([\s\S]*?)<\/title>/.exec(p);
    const pub = /<published>([^<]+)<\/published>/.exec(p);
    const desc = /<media:description>([\s\S]*?)<\/media:description>/.exec(p);
    if (!id) continue;
    out.push({
      videoId: id[1].trim(),
      title: decodeEntities(title ? title[1] : "").trim(),
      published: pub ? pub[1].trim() : "",
      description: decodeEntities(desc ? desc[1] : "").trim(),
    });
  }
  return out;
}

export async function getNewVideos(state, channels) {
  const fresh = [];
  let changed = false;
  const cutoff = Date.now() - WEEK_MS;
  for (const ch of channels) {
    const key = ch.handle.replace(/^@/, "");
    try {
      const cid = await resolveChannelId(ch.handle, state);
      const xml = await fetchText("https://www.youtube.com/feeds/videos.xml?channel_id=" + cid);
      const entries = parseYouTubeRss(xml).filter((e) => e.published).sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
      if (!entries.length) continue;
      const seen = state.last_video_id[key];
      if (!seen) {
        state.last_video_id[key] = { id: entries[0].videoId, published: entries[0].published };
        changed = true;
        continue;
      }
      for (const e of entries) {
        if (Date.parse(e.published) > Date.parse(seen.published) && e.videoId !== seen.id && Date.parse(e.published) >= cutoff) {
          fresh.push({ key, ch, e, url: "https://youtu.be/" + e.videoId });
        }
      }
    } catch (err) {
      console.log("YouTube " + key + ": " + err.message);
    }
  }
  fresh.sort((a, b) => Date.parse(a.e.published) - Date.parse(b.e.published));
  return { fresh, changed };
}

export function parseRssItems(xml) {
  const out = [];
  const parts = xml.split("<item>").slice(1);
  for (const p of parts) {
    const t = /<title>([\s\S]*?)<\/title>/.exec(p);
    const l = /<link>([\s\S]*?)<\/link>/.exec(p);
    const d = /<pubDate>([^<]+)<\/pubDate>/.exec(p);
    const s = /<source[^>]*>([\s\S]*?)<\/source>/.exec(p);
    if (!t || !l) continue;
    const clean = (x) => decodeEntities(x.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
    out.push({ title: clean(t[1]), link: clean(l[1]), date: d ? d[1].trim() : "", source: s ? clean(s[1]) : "" });
  }
  return out;
}

export async function gatherNews(queries, limit = 5) {
  const seen = new Set();
  const out = [];
  for (const q of queries) {
    try {
      const url = "https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=ru&gl=RU&ceid=RU:ru";
      const items = parseRssItems(await fetchText(url));
      let taken = 0;
      for (const it of items) {
        const key = it.title.toLowerCase().slice(0, 60);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(it);
        taken++;
        if (taken >= 2 || out.length >= limit) break;
      }
    } catch (err) {
      console.log("News: " + err.message);
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

// ---- Подборка «Что у блогеров» ----

const FITNESS_WORDS = ["трениров", "упражнен", "подход", "зал", "штанг", "гантел", "турник", "брусь", "присед", "жим", "тяга", "кардио", "бег", "похуд", "вес", "масса", "мышц", "пресс", "растяжк", "гибкост", "питани", "белок", "калори", "рацион", "диет", "добавк", "протеин", "здоров", "сон", "восстановлен", "травм", "осанк", "шея", "спина", "колен"];
export function isFitness(text) {
  const low = String(text).toLowerCase();
  return FITNESS_WORDS.some((w) => low.includes(w));
}

function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

// Свежие новости блогеров: YouTube + Telegram + Google News, окно 72ч -> 168ч.
// Данные тянутся один раз за запуск, кэша между запусками нет.
export async function getBloggerNews(state, bloggers, opts = {}) {
  const seen = new Set(state.seen_blogger || []);
  const idsBefore = JSON.stringify(state.yt_channel_ids || {});
  const raw = [];

  for (const b of bloggers || []) {
    const name = b.name;
    // а) YouTube: последние 15 видео, фитнес-фильтр по заголовку + описанию
    try {
      const cid = await resolveChannelId(b.handle, state);
      const xml = await fetchText("https://www.youtube.com/feeds/videos.xml?channel_id=" + cid);
      const entries = parseYouTubeRss(xml)
        .filter((e) => e.published)
        .sort((a, c) => Date.parse(c.published) - Date.parse(a.published))
        .slice(0, opts.ytLimit || 15);
      for (const e of entries) {
        if (!isFitness(e.title + " " + e.description)) continue;
        raw.push({
          kind: "yt", name,
          url: "https://youtu.be/" + e.videoId,
          published: e.published,
          text: stripLinks(e.title + " " + e.description.slice(0, 300)),
          key: "yt:" + e.videoId,
        });
      }
    } catch (err) { console.log("bloggers yt " + b.handle + ": " + err.message); }

    // б) Telegram: если поле пустое — шаг пропускается без ошибки
    if (b.telegram) {
      const h = String(b.telegram).replace(/^@/, "");
      try {
        const posts = parseTgPage(await fetchText("https://t.me/s/" + h), h);
        for (const p of posts) {
          if (!p.date || !p.text || !isFitness(p.text)) continue;
          raw.push({
            kind: "tg", name,
            url: "https://t.me/" + h + "/" + p.id,
            published: p.date,
            text: stripLinks(p.text).slice(0, 300),
            key: "tg:" + h + ":" + p.id,
          });
        }
      } catch (err) { console.log("bloggers tg " + h + ": " + err.message); }
    }

    // в) Google News: отдельный запрос по имени, фитнес-фильтр, окно по дате
    try {
      const q = encodeURIComponent('"' + name.replace(/\([^)]*\)/g, "").trim() + '"');
      const items = parseRssItems(await fetchText("https://news.google.com/rss/search?q=" + q + "&hl=ru&gl=RU&ceid=RU:ru"));
      for (const it of items) {
        const t = Date.parse(it.date);
        if (!Number.isFinite(t)) continue;
        if (!isFitness(it.title)) continue;
        raw.push({
          kind: "news", name,
          url: it.link,
          published: new Date(t).toISOString(),
          text: stripLinks(it.title),
          key: "news:" + fnv(it.link + "|" + it.title),
        });
      }
    } catch (err) { console.log("bloggers news " + name + ": " + err.message); }
  }

  const changed = JSON.stringify(state.yt_channel_ids || {}) !== idsBefore;

  // Окно свежести + дедуп + не больше одного пункта на блогера + топ-5 от свежего к старому
  const pick = (hours) => {
    const cutoff = Date.now() - hours * 3600 * 1000;
    const byKey = new Map();
    for (const it of raw) {
      const t = Date.parse(it.published);
      if (!Number.isFinite(t) || t < cutoff) continue;
      if (seen.has(it.key) || byKey.has(it.key)) continue;
      byKey.set(it.key, it);
    }
    const all = [...byKey.values()].sort((a, c) => Date.parse(c.published) - Date.parse(a.published));
    const perName = new Map();
    for (const it of all) if (!perName.has(it.name)) perName.set(it.name, it);
    return [...perName.values()].sort((a, c) => Date.parse(c.published) - Date.parse(a.published)).slice(0, 5);
  };

  let items = pick(72);
  if (items.length < 3) items = pick(168);
  if (items.length < 3) return { items: [], changed };
  return { items, changed };
}
