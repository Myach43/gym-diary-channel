// sources.mjs — источники без ключей. Только разрешённые домены.
import { hasSampleSizeEn } from "./format.mjs";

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

// Рекламу ищем ТОЛЬКО в заголовке: у фитнес-блогеров «промокод» и «скидка» стоят
// в описании почти всегда (проверено на Верьёминой и Красавине). Фильтр по описанию
// вычёркивает канал целиком — так подборка не наберёт трёх пунктов никогда.
// \b в JS не дружит с кириллицей, поэтому границы слова заданы явно, а у
// слов-признаков разрешены окончания (марафона, курсы, потоки).
// Исключения: «марафонец» (человек, а не набор), «курсив/курсор», «интенсивный»
// и «интенсивность» — это легальные видео о тренировках, а не реклама курса.
const AD_TITLE = /(?:^|[^а-яё])(?:марафон(?!ец|ца|цев)|курс(?!ив|ор)|поток|интенсив(?!н))(?:а|у|ом|е|ы|и|ов|ам|ами|ах|ой)?(?:[^а-яё]|$)|предзапис|вебинар|скидк|промокод|старт продаж|розыгрыш|наставничеств|мест осталось|успей/i;
// «набор массы» и «обучение технике» — тематический контент, не реклама.
const AD_ANY = /набор\s+(?:на\s+)?(?:курс|поток|групп)|обучени[ея]\s+(?:на|по)\s*курс/i;
export function isAd(title, description = "") {
  if (AD_TITLE.test(String(title))) return true;
  return AD_ANY.test(String(title) + " " + String(description));
}

export function isExpertise(text) {
  const low = String(text).toLowerCase();
  if (!low.trim()) return false;
  if (low.includes("промокод")) return false;
  let n = 0;
  for (const w of EXPERT_WORDS) if (low.includes(w)) n++;
  return n >= 2;
}

// Анонс ролика или разбор? Решаем по СЫРОМУ тексту: stripLinks вырезает ссылки,
// и после него анонс уже не отличить от экспертизы.
const ZH_VIDEO = /(?:youtu\.be|youtube\.com\/(?:watch|shorts))|новое видео|новый ролик|новый выпуск|вышло видео|смотрите (?:видео|разбор|ролик)|доступна на канале/i;
// Реклама и анонсы товара — не экспертиза: канал должен получать только разборы.
const ZH_AD = /розыгрыш|подарок|промокод|скидк|скоро (?:на|выйдет)|выйдет (?:подробный )?выпуск|пишите в комментариях|что ждёте|успей|предзаказ/i;
export function classifyZh(text) {
  const raw = String(text || "");
  if (!raw.trim()) return "skip";
  if (ZH_VIDEO.test(raw)) {
    // Анонс курса/марафона — не видео рубрики. Проверяем заголовок (первую строку),
    // и сразу skip: иначе текст с «состав»/«калорий» уйдёт в экспертизу.
    const first = raw.split("\n").map((l) => l.trim()).filter(Boolean)[0] || "";
    if (isAd(first)) return "skip";
    return "video";
  }
  if (ZH_AD.test(raw)) return "skip";
  if (isExpertise(raw)) return "expertise";
  return "skip";
}

// Новые посты ЖЖГИСЬ. Анонсы видео уходят в рубрику видео, разборы — в экспертизу.
// Первый запуск (last_tg_id=0) — только знакомство, без постов.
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
  if (!state.last_tg_id) return { bootstrap: maxId, posts: [], videos: [] };
  const cutoff = Date.now() - WEEK_MS;
  // Сначала классификация по сырому тексту, уже потом фильтры для экспертиз.
  const fresh = [...all.values()]
    .filter((x) => x.id > state.last_tg_id && (!x.date || Date.parse(x.date) >= cutoff))
    .sort((a, b) => a.id - b.id)
    .map((x) => ({ ...x, kind: classifyZh(x.text) }));
  return {
    bootstrap: 0,
    posts: fresh.filter((x) => x.kind === "expertise"),
    videos: fresh.filter((x) => x.kind === "video"),
  };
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
        // Реклама курсов и марафонов — не видео рубрики. Отметку на такой ролик
        // не двигаем: отсеется и в следующий раз, а нормальный ролик недели ещё возьмём.
        if (isAd(e.title, e.description)) continue;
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

// Свежие видео блогеров. Только YouTube, без Google News и Telegram.
// Реклама фильтруется по заголовку; описания не трогаем — там почти всегда промокод.
// Порядок — по популярности канала (subs из sources.json), затем по свежести.
export async function getBloggerNews(state, bloggers, opts = {}) {
  const seen = new Set(state.seen_blogger || []);
  const idsBefore = JSON.stringify(state.yt_channel_ids || {});
  const raw = [];

  for (const b of bloggers || []) {
    const name = b.name;
    try {
      const cid = await resolveChannelId(b.handle, state);
      const xml = await fetchText("https://www.youtube.com/feeds/videos.xml?channel_id=" + cid);
      const entries = parseYouTubeRss(xml)
        .filter((e) => e.published)
        .sort((a, c) => Date.parse(c.published) - Date.parse(a.published))
        .slice(0, opts.ytLimit || 15);
      for (const e of entries) {
        if (isAd(e.title, e.description)) continue;
        raw.push({
          kind: "yt", name,
          url: "https://youtu.be/" + e.videoId,
          published: e.published,
          text: stripLinks(e.title + "\n" + e.description.slice(0, 300)),
          key: "yt:" + e.videoId,
          subs: Number(b.subs) || 0,
        });
      }
    } catch (err) { console.log("bloggers yt " + b.handle + ": " + err.message); }
  }

  const changed = JSON.stringify(state.yt_channel_ids || {}) !== idsBefore;
  const limit = opts.limit || 5;

  // Окно свежести 72ч -> 168ч, один пункт на блогера, порядок по подписчикам.
  const pick = (hours) => {
    const cutoff = Date.now() - hours * 3600 * 1000;
    const byName = new Map();
    for (const it of raw) {
      const t = Date.parse(it.published);
      if (!Number.isFinite(t) || t < cutoff) continue;
      if (seen.has(it.key)) continue;
      const prev = byName.get(it.name);
      if (!prev || Date.parse(it.published) > Date.parse(prev.published)) byName.set(it.name, it);
    }
    return [...byName.values()]
      .sort((a, c) => (c.subs - a.subs) || (Date.parse(c.published) - Date.parse(a.published)))
      .slice(0, limit);
  };

  let items = pick(72);
  if (items.length < 3) items = pick(168);
  if (items.length < 3) return { items: [], changed };
  return { items, changed };
}

// ---- Исследования: Europe PMC (PubMed + Cochrane, без ключа) ----

const EPMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";
const DESIGNS = '(PUB_TYPE:"Randomized Controlled Trial" OR PUB_TYPE:"Systematic Review" OR PUB_TYPE:"Meta-Analysis")';

// Служебные слова из заголовков RCT: по ним аналог найдётся где угодно, только не по теме.
const SCI_STOP = new Set(["effects", "effect", "effective", "randomized", "randomised", "controlled", "trial", "trials",
  "study", "studies", "systematic", "review", "meta", "analysis", "versus", "among", "adults", "older",
  "young", "women", "men", "male", "female", "human", "humans", "results", "background", "methods",
  "conclusion", "conclusions", "objective", "purpose", "design", "setting", "participants", "group",
  "groups", "outcomes", "intervention", "compared", "association", "associated", "role", "impact", "using"]);

const ymd = (d) => d.toISOString().slice(0, 10);

async function epmc(query, sort, size = 25) {
  const url = EPMC + "?query=" + encodeURIComponent(query)
    + "&format=json&resultType=core&pageSize=" + size
    + (sort ? "&sort=" + encodeURIComponent(sort) : "");
  const j = JSON.parse(await fetchText(url));
  return (j.resultList && j.resultList.result) || [];
}

function paperOf(r) {
  if (!r) return null;
  const id = String(r.pmid || r.pmcid || r.doi || "").trim();
  if (!id) return null; // без идентификатора дедуп схлопнул бы все такие записи в один ключ
  const key = (r.pmid ? "pmid:" : r.pmcid ? "pmcid:" : "doi:") + id;
  const journal = (r.journalInfo && r.journalInfo.journal && r.journalInfo.journal.title)
    || (r.journalInfo && r.journalInfo.journalIssue && r.journalInfo.journalIssue.journalIssueType) || "";
  const abstract = decodeEntities(String(r.abstractText || ""))
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const date = String(r.firstPublicationDate || r.pubYear || "").slice(0, 10);
  const url = r.pmid ? "https://europepmc.org/article/MED/" + r.pmid
    : ("https://europepmc.org/article/PMC/" + String(r.pmcid));
  return {
    key, pmid: r.pmid || "", pmcid: r.pmcid || "", doi: r.doi || "",
    title: decodeEntities(String(r.title || "")).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
    abstract, journal: String(journal || "").trim(), date, url,
    cited: Number(r.citedByCount) || 0,
  };
}

// Новое исследование по теме. Окно расширяется 30 -> 90 -> 365 дней, пока не найдётся.
// Сортировка P_PDATE_D desc: с FIRST_PDATE desc Europe PMC отдаёт 503 (проверено).
export async function getResearch(state, queries, opts = {}) {
  const seen = new Set(state.seen_research || []);
  const windows = opts.windows || [30, 90, 365];
  const to = new Date();
  for (const days of windows) {
    const from = new Date(Date.now() - days * 86400000);
    for (const item of queries || []) {
      const q = `(${item.q}) AND ${DESIGNS} AND FIRST_PDATE:[${ymd(from)} TO ${ymd(to)}] AND LANG:"eng"`;
      let rows = [];
      try { rows = await epmc(q, "P_PDATE_D desc", 25); }
      catch (err) { console.log("EPMC: " + err.message); }
      await sleep(450);
      for (const r of rows) {
        const p = paperOf(r);
        if (!p || seen.has(p.key)) continue;
        if (p.abstract.length < 400) continue; // без абстракта писать не о чем
        // Гейт рубрики требует размер выборки. Если в абстракте его нет
        // (обзор без числа участников), модель вынуждена выдумывать — пропускаем.
        if (!hasSampleSizeEn(p.title + " " + p.abstract)) continue;
        const low = (p.title + " " + p.abstract).toLowerCase();
        const must = item.must || [];
        if (must.length && !must.some((w) => low.includes(String(w).toLowerCase()))) continue;
        p.topic = item.q;
        p.must = must;
        p.analogTheme = Array.isArray(item.analog_theme) ? item.analog_theme : [];
        p.windowDays = days;
        return { paper: p, changed: false };
      }
    }
  }
  return { paper: null, changed: false };
}

// Похожее старое исследование: ищем по общей предметной фразе из заголовка
// («resistance training»), а не по отдельным словам. Иначе совпадают «training»
// и «failure» из разных смыслов — и в пост попадает чужая работа.
export async function getResearchAnalog(paper, minDays = 365) {
  if (!paper) return null;

  // Дефисы и тире не должны мешать («time restricted» = «time-restricted»),
  // а «creatine kinase» — маркер повреждения мышц, а не добавка креатина.
  const norm = (s) => String(s).toLowerCase()
    .replace(/[-\u2010-\u2015]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/creatine kinase/g, "ck")
    .trim();
  const theme = (paper.analogTheme || []).map(norm).filter(Boolean);
  if (!theme.length) return null; // темы нет — сравнение не пишем

  // Тема должна подходить к самой свежей статье, иначе она не про этот запрос.
  const selfAll = norm(paper.title + " " + paper.abstract);
  const selfHits = theme.filter((t) => selfAll.includes(t)).length;
  if (selfHits < 2) {
    console.log(`аналог: тема запроса не совпала со статьёй (${selfHits}/${theme.length})`);
    return null;
  }

  const anchor = Date.parse(paper.date || "") || Date.now();
  const to = new Date(anchor - minDays * 86400000);
  if (to.getTime() < Date.parse("2000-01-01")) return null;

  const toks = String(paper.title).toLowerCase().match(/[a-z]{4,}/g) || [];
  const pairs = [];
  for (let i = 0; i < toks.length - 1; i++) {
    const a = toks[i], b = toks[i + 1];
    if (SCI_STOP.has(a) || SCI_STOP.has(b)) continue;
    pairs.push([a, b]);
  }
  if (!pairs.length) return null; // сравнивать не по чему — сравнение не пишем

  const stat = { scanned: 0, short: 0, service: 0, theme: 0, title: 0, old: 0 };
  const report = () => console.log(
    `аналог: просмотрено ${stat.scanned} | отклонено: короткий абстракт ${stat.short}, ` +
    `служебный тип ${stat.service}, тема ${stat.theme}, нет темы в заголовке ${stat.title}, ` +
    `младше ${minDays} дн. ${stat.old}`
  );

  for (const [a, b] of pairs.slice(0, 4)) {
    const q = `("${a} ${b}") AND FIRST_PDATE:[2000-01-01 TO ${ymd(to)}] AND LANG:"eng"`;
    let rows = [];
    try { rows = await epmc(q, "", 25); }
    catch (err) { console.log("EPMC аналог: " + err.message); continue; }
    await sleep(450);

    for (const r of rows) {
      const p = paperOf(r);
      if (!p || p.key === paper.key) continue;
      stat.scanned++;
      if (p.abstract.length < 400) { stat.short++; continue; }
      if (/statement|guideline|checklist|reporting|protocol|consensus/i.test(p.title)) { stat.service++; continue; }

      const lowTitle = norm(p.title);
      const lowAll = norm(p.title + " " + p.abstract);
      const hits = theme.filter((t) => lowAll.includes(t)).length;
      const inTitle = theme.some((t) => lowTitle.includes(t));
      if (hits < 2) { stat.theme++; continue; }
      if (!inTitle) { stat.title++; continue; }

      const low = p.title.toLowerCase();
      const root = (w) => w.slice(0, Math.max(4, w.length - 1));
      if (!low.includes(root(a)) || !low.includes(root(b))) continue;
      const gap = (anchor - Date.parse(p.date || "")) / 86400000;
      if (!Number.isFinite(gap) || gap < minDays) { stat.old++; continue; }
      report();
      return p;
    }
  }
  report();
  return null;
}
