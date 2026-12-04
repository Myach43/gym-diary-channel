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

export function parseTgPage(html, channel = "zhzhgiss") {
  const posts = [];
  const parts = html.split('data-post="' + channel + "/");
  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i];
    const idm = /^(\d+)/.exec(chunk);
    if (!idm) continue;
    const id = Number(idm[1]);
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

// Мемы: текст трендов + новости. Видео не скачиваем.
export async function getMemeMaterial(cfg, mskDateISO) {
  let trendText = "";
  const d = new Date(mskDateISO + "T12:00:00Z");
  for (let i = 0; i < 2 && !trendText; i++) {
    const day = new Date(d.getTime() - i * 86400000).toISOString().slice(0, 10);
    try {
      const txt = htmlToText(await fetchText("https://viralremix.org/tiktok-trends/" + day, { tries: 1 }));
      if (txt.length > 200) trendText = txt.slice(0, 3500);
    } catch { }
  }
  let news = [];
  try { news = await gatherNews(cfg.meme_queries || ["мем спортзал", "фитнес мем"], 3); } catch { }
  if (!trendText && !news.length) return null;
  return { trendText, news };
}
