// format.mjs — разметка, эмодзи и гейты качества. Без внешних зависимостей.

const EMOJI_SEQ = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*|[\u{1F1E6}-\u{1F1FF}]{2}|[#0-9]\uFE0F\u20E3/gu;

export function countEmoji(text) {
  return (text.match(EMOJI_SEQ) || []).length;
}

export function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function htmlToPlain(html) {
  return String(html)
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

// Стем имени для гейта подборки блогеров: фамилия без конечной гласной.
// «Антонина Верьёмина» -> верьёмин, «Павел Тулюпа» -> тулюп, «SJBody» -> sjbody,
// «22X22 (Маша и Никита)» -> 22x22 (скобки отбрасываются, бренд не режется).
export function nameStem(name) {
  const clean = String(name).replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const words = clean.split(" ").filter(Boolean);
  // Латинские бренды («LITVINOV FIT», «your fit») берём целиком: иначе у обоих
  // стем «fit», и гейт путает каналы.
  if (words.length >= 2 && words.every((w) => /^[A-Za-z0-9._-]+$/.test(w))) return clean.toLowerCase();
  const strip = (w) => {
    const word = w.toLowerCase().replace(/^[^\p{L}\p{N}]+/u, "").replace(/[^\p{L}\p{N}]+$/u, "");
    return word.replace(/[аеёиоуыэюя]$/, "").replace(/[ьй]$/, "");
  };
  return strip(words[words.length - 1]);
}

// plain-откат: сохранить адрес ссылки, иначе источник теряется.
export function plainWithLinks(html) {
  const withUrls = String(html).replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, u, t) => t + " (" + u + ")");
  return htmlToPlain(withUrls);
}

// Научные числа: абсолютный допуск ±1 недопустим (p=0.05 и p=0.9 различаются на 0.85).
// Мелкие (p-value, размер эффекта) сравниваем с мелкими, крупные (n, %, кг) — с крупными:
// иначе 0.9 «округляется» до 1 из даты публикации.
export function nearSourceSci(v, set) {
  for (const s of set) {
    const w = Number(String(s).replace(",", "."));
    if (!Number.isFinite(w)) continue;
    if (v === w) return true;
    const small = Math.abs(v) < 1 && Math.abs(w) < 1;
    const big = Math.abs(v) >= 1 && Math.abs(w) >= 1;
    if (!small && !big) continue;
    const tol = small ? Math.max(0.005, Math.abs(w) * 0.02) : Math.max(0.5, Math.abs(w) * 0.05);
    if (Math.abs(v - w) <= tol) return true;
  }
  return false;
}

// Числа прописью из англоязычных абстрактов («Fifty-one women» -> 51):
// иначе модель переводит их в цифры, а гейт чисел считает число выдуманным.
const WORD_ONES = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const WORD_TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export function wordNumbers(text) {
  const out = new Set();
  const tokens = String(text || "").toLowerCase().replace(/[\u2010-\u2015-]/g, " ").match(/[a-z]+/g) || [];
  let total = 0, current = 0, active = false;
  const flush = () => {
    const n = total + current;
    if (active && n > 0) out.add(String(n));
    total = 0; current = 0; active = false;
  };
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i];
    if (has(WORD_ONES, w)) { current += WORD_ONES[w]; active = true; }
    else if (has(WORD_TENS, w)) { current += WORD_TENS[w]; active = true; }
    else if (w === "hundred") { current = Math.max(1, current) * 100; active = true; }
    else if (w === "thousand") { total += Math.max(1, current) * 1000; current = 0; active = true; }
    else if (w === "and" && active && i + 1 < tokens.length &&
      (has(WORD_ONES, tokens[i + 1]) || has(WORD_TENS, tokens[i + 1]))) continue;
    else flush();
  }
  flush();
  return out;
}

// Размер выборки: русский текст поста и английский абстракт статьи.
const RU_PEOPLE = String.raw`(?:участн\p{L}*|человек\p{L}*|люд\p{L}*|пациент\p{L}*|добровольц\p{L}*|испытуем\p{L}*|мужчин\p{L}*|женщин\p{L}*|девуш\p{L}*|юнош\p{L}*|спортсмен\p{L}*|взросл\p{L}*)`;
const SAMPLE_RU_RE = new RegExp(
  `${RU_PEOPLE}[^.\\n]{0,60}?\\d|\\d[^.\\n]{0,60}?${RU_PEOPLE}|(?:^|[^\\p{L}])n\\s*=\\s*\\d+|выборк\\p{L}*[^.\\n]{0,30}?\\d`,
  "iu"
);
const EN_NUM_WORD = "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand";
const EN_NUMBER = String.raw`(?:\d+(?:[.,]\d+)?|(?:${EN_NUM_WORD})(?:[\s-]+(?:and[\s-]+)?(?:${EN_NUM_WORD}))*)`;
const EN_PEOPLE = String.raw`(?:participants?|patients?|subjects?|volunteers?|women|men|adults?|children|adolescents?|individuals|runners?|athletes?|people|persons?)`;
const SAMPLE_EN_RE = new RegExp(
  String.raw`\b${EN_NUMBER}\b[^.]{0,55}?\b${EN_PEOPLE}\b|\b${EN_PEOPLE}\b[^.]{0,55}?\b${EN_NUMBER}\b|\bn\s*=\s*\d+`,
  "i"
);

export function hasSampleSizeRu(text) {
  return SAMPLE_RU_RE.test(String(text || ""));
}

export function hasSampleSizeEn(text) {
  return SAMPLE_EN_RE.test(String(text || ""));
}

// Простая разметка модели -> Telegram HTML. Порядок по ТЗ: экранировать всё, потом вернуть разметку.
export function convert(raw) {
  const errors = [];
  let text = String(raw).replace(/\r/g, "").trim();

  // Защищаем @упоминания и слова с внутренним подчёркиванием (Zhelezny_dnevnik43 и т.п.)
  const saved = [];
  text = text.replace(/@[A-Za-z0-9_]+|[A-Za-zА-Яа-яЁё0-9]+(?:_[A-Za-zА-Яа-яЁё0-9]+)+/g, (m) => {
    saved.push(m);
    return "\u0000" + (saved.length - 1) + "\u0000";
  });

  text = escapeHtml(text);
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  text = text.replace(/_([^_\n]+)_/g, "<i>$1</i>");

  const out = [];
  let inQ = false;
  for (const line of text.split("\n")) {
    const m = /^&gt;\s?(.*)$/.exec(line);
    if (m) {
      if (!inQ) { out.push("<blockquote>"); inQ = true; }
      out.push(m[1]);
    } else {
      if (inQ) { out.push("</blockquote>"); inQ = false; }
      out.push(line);
    }
  }
  if (inQ) out.push("</blockquote>");
  text = out.join("\n");

  // Непарные маркеры = ошибка генерации. Одиночная * допустима: 3*8 и 5 * 5 — арифметика.
  if (text.includes("**")) errors.push("непарный маркер **");
  if (text.includes("_")) errors.push("непарный маркер _");

  text = text.replace(/\u0000(\d+)\u0000/g, (_, i) => saved[Number(i)]);
  text = text.replace(/\n{3,}/g, "\n\n").trim();
  return { html: text, errors };
}

// Модель пишет простой текст: **жирный** и «• » для пунктов.
// Rich-markdown понимает **жирный** как есть, а список — только через «- ».
// Вердикт дайджеста и подборки — отдельной цитатой под разделителем.
export function toRichMarkdown(raw, task) {
  let t = String(raw).replace(/\r/g, "").trim();
  const arr = t.split("\n").map((l) => l.replace(/^\s*•\s?/, "- "));
  t = arr.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  // Заголовок поста: первый жирный лид становится настоящим заголовком rich-разметки.
  // У дайджеста и подборки лид не жирный — делаем заголовком первую строку, если она короткая.
  {
    const lines = t.split("\n");
    const k = lines.findIndex((l) => l.trim());
    if (k >= 0) {
      const bold = lines[k].trim().match(/^\*\*(.+?)\*\*[:.]?$/);
      const plain = lines[k].trim();
      if (bold) lines[k] = "## " + bold[1].trim();
      else if (task && (task.type === "digest" || task.type === "bloggers") && plain.length <= 120 && !plain.startsWith("- "))
        lines[k] = "## " + plain;
      t = lines.join("\n");
    }
  }

  if (task && (task.type === "digest" || task.type === "bloggers")) {
    const lines = t.split("\n");
    let i = lines.length - 1;
    while (i >= 0 && !lines[i].trim()) i--;
    if (i >= 0 && lines[i].trim() && !lines[i].trim().startsWith("- ")) {
      lines[i] = "> " + lines[i].trim();
      lines.splice(i, 0, "", "---", "");
    }
    t = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  return t;
}

// Маркер ссылки. Три формы, все рабочие:
//   [[1]]фраза[[/1]]        — явная пара;
//   [[1]]фраза.             — ссылка до конца предложения;
//   фраза [[1]].            — модель любит ставить маркер в конец: ссылка на всё предложение.
// Последняя форма нужна потому, что маленькая модель стабильно «цитирует» в конце фразы.
export function markerSpan(text, n) {
  const s = String(text);
  const tag = "[[" + n + "]]";
  const i = s.indexOf(tag);
  if (i < 0) return null;
  const after = i + tag.length;
  const closeTag = "[[/" + n + "]]";
  const close = s.indexOf(closeTag, after);

  if (close >= 0) {
    return { from: i, to: close + closeTag.length, label: s.slice(after, close).trim() };
  }
  const rest = s.slice(after);
  const m = /[.!?\n]/.exec(rest);
  const stop = m ? after + m.index : s.length;
  const forward = s.slice(after, stop).trim();
  if (forward) return { from: i, to: stop, label: forward };

  // Маркер стоит после фразы: берём предложение перед ним.
  const before = s.slice(0, i);
  const bm = /(?:^|[.!?\n])([^.!?\n]*)$/.exec(before);
  const seg = bm ? bm[1] : before;
  if (!seg.trim()) return null;
  return { from: i - seg.length, to: after, label: seg.trim() };
}

export function markerBody(text, n) {
  const span = markerSpan(text, n);
  if (!span) return null;
  return String(span.label).replace(/\*\*/g, "").trim();
}

export function markerProblem(text, n) {
  const body = markerBody(text, n);
  if (body === null) return "нет маркера [[" + n + "]]";
  if (!body) return "маркер пустой";
  if (body.length > 200) return "фраза для ссылки длиннее 200 знаков";
  if (!/[\p{L}]{3}/u.test(body)) return "в маркере нет слов";
  return "";
}

export function markerOk(text, n) {
  return !markerProblem(text, n);
}

// Гейты по ТЗ. raw — текст модели, finalHtml — готовый пост со ссылками от скрипта.
export function runGates(raw, finalHtml, task, people) {
  const errors = [];
  const low = raw.toLowerCase();

  const conv = convert(raw);
  errors.push(...conv.errors);
  if (/<\/?[a-z][^>]*>/i.test(raw)) errors.push("HTML-теги в тексте модели");
  if (/\[[^\]\n]*\]\([^)\n]*\)/.test(raw)) errors.push("markdown-ссылка");
  if (/^\s{0,3}#{1,6}(?:\s|$)/m.test(raw)) errors.push("заголовок #");
  if (/^\s*-{3,}\s*$/m.test(raw)) errors.push("горизонтальная линия");

  if (/https?:\/\/|www\./i.test(raw) || /\b[a-z0-9-]+\.(?:ru|com|org|net|io|me|be|tv|app|dev|gl|ly|co|su|info|рф)(?:[\/\s.,;:!?)]|$)/i.test(raw))
    errors.push("ссылка в тексте модели (ссылки добавляет только скрипт)");

  const atAll = (raw.match(/@/g) || []).length;
  const atOk = (raw.match(/@Zhelezny_dnevnik43(?![A-Za-z0-9_])/g) || []).length;
  if (atAll !== atOk) errors.push("посторонний @");

  const nB = (finalHtml.match(/<b>/g) || []).length;
  const nI = (finalHtml.match(/<i>/g) || []).length;
  const nQ = (finalHtml.match(/<blockquote>/g) || []).length;
  if (nB > 3) errors.push("жирных фрагментов больше 3");
  if (nI > 1) errors.push("курсива больше 1");
  if (nQ > 1) errors.push("цитат больше 1");

  const nE = countEmoji(raw);
  if (nE > task.emojiMax) errors.push("эмодзи " + nE + " > " + task.emojiMax);

  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  // Маркер пункта один для дайджеста и подборки — «• »: так написано в системном промпте.
  const bullets = lines.filter((l) => l.startsWith("• "));
  const anyList = lines.filter((l) => /^(?:[•\-–*]|\d+[.)])\s+/.test(l));

  // Запрещённые зачины: анонс вместо ставки.
  if (task.type !== "video" && lines.length) {
    const first = lines[0].toLowerCase();
    for (const b of ["что публиковали", "в последние дни", "расскажу о", "сегодня поговорим", "давайте разбер", "хочу рассказать"])
      if (first.startsWith(b)) errors.push("запрещённый зачин: " + b);
  }

  if (task.type === "digest" || task.type === "bloggers") {
    if (anyList.length !== bullets.length) errors.push("маркер только •");
    if (bullets.length !== task.items.length) errors.push("пунктов " + bullets.length + ", нужно " + task.items.length);
    if (lines[0] && lines[0].startsWith("• ")) errors.push("сначала вступление, потом пункты");
    // Финальный вердикт отдельной строкой после пунктов.
    if (lines.length && lines[lines.length - 1].startsWith("• ")) errors.push("нужен финальный вердикт отдельной строкой");
  } else if (anyList.length) {
    errors.push("списки разрешены только в дайджесте и подборке блогеров");
  }

  // Подборка блогеров: в пункте i — имя блогера в начале строки (вне маркеров) и стем.
  if (task.type === "bloggers") {
    task.items.forEach((it, i) => {
      if (!people.includes(it.name)) errors.push("блогера нет в people.md: " + it.name);
      const stem = nameStem(it.name);
      const rawBody = bullets[i] ? bullets[i].slice(2).trim() : "";
      // Модель иногда ставит маркер перед именем: для проверок имени его снимаем.
      const body = rawBody.replace(/^\[\[\d+\]\]\s*/, "");
      if (body && !body.toLowerCase().includes(stem)) errors.push("в пункте " + (i + 1) + " нет имени: " + it.name);
      if (body && !body.toLowerCase().startsWith(it.name.toLowerCase())) errors.push("пункт " + (i + 1) + " должен начинаться с имени: " + it.name);
      const problem = markerProblem(rawBody, i + 1);
      if (body && problem) errors.push("пункт " + (i + 1) + ": " + problem);
    });
  }

  // Исследование: ссылку на источник ставит скрипт по названию журнала,
  // поэтому маркеры от модели здесь не требуются. Проверяем размер выборки —
  // иначе пост «учёные выяснили» ни о ком.
  if (task.type === "research") {
    if (!hasSampleSizeRu(raw)) errors.push("нет размера выборки (сколько человек участвовало)");
  }

  for (const w of ["революц", "уникальн", "инновацион"]) if (low.includes(w)) errors.push("запрещённое слово: " + w);
  if (/не\s+[^,.\n]{1,40},\s+а\s/.test(low)) errors.push("конструкция «не X, а Y»");
  if (low.includes("друзь")) errors.push("«друзья»");
  if (/подпис(?:ывай|ись|аться)/.test(low)) errors.push("призыв подписаться");
  if (task.noExclaim && raw.includes("!")) errors.push("восклицательный знак");
  if (task.spoilerCheck && /оказалось|доказал|выяснил|итог/.test(low)) errors.push("спойлер в видео-посте");

  if (task.mustInclude && !low.includes(task.mustInclude.toLowerCase())) errors.push("нет обязательной фразы: " + task.mustInclude);
  if (task.authorForm) {
    if (!people.includes(task.authorForm)) errors.push("автора нет в people.md: " + task.authorForm);
    else if (task.type === "video") {
      // В видео имя стоит в родительном падеже («У Владимира Олефиренко»), точная форма не совпадёт.
      if (!low.includes(nameStem(task.authorForm))) errors.push("нет имени автора в тексте: " + task.authorForm);
    } else if (!raw.includes(task.authorForm)) errors.push("нет точной формы автора из people.md");
  }

  if (task.checkNumbers) {
    const nums = raw.match(/\d+(?:[.,]\d+)?/g) || [];
    for (const n of nums) {
      const key = n.replace(",", ".");
      const alt = /^\d+$/.test(key) ? String(Number(key)) : key;
      if (task.type === "research") {
        // Научные числа — строго: p=0.05 и p=0.9 не должны проходить друг за друга.
        if (!nearSourceSci(Number(key), task.numbers)) errors.push("число не из источника: " + n);
        continue;
      }
      if (!task.numbers.has(key) && !task.numbers.has(alt)) errors.push("число не из источника: " + n);
    }
  }

  if (task.featureWords) {
    for (const w of task.featureWords) {
      const stem = w.toLowerCase().slice(0, 5);
      if (!low.includes(stem)) errors.push("в посте нет слова функции: " + w);
    }
  }

  // Длина — по тексту модели, без ссылок, которые добавляет скрипт.
  const len = Array.from(htmlToPlain(conv.html)).length;
  if (len < task.lenMin || len > task.lenMax) errors.push("длина " + len + ", нужно " + task.lenMin + "–" + task.lenMax);

  return { ok: errors.length === 0, errors, len };
}

// Страховка от потери поста из-за пары лишних знаков: режем хвост по границе
// предложения. Работаем по тексту модели, а не по HTML, чтобы не поехала разметка.
export function fitLength(raw, task) {
  const max = Number(task && task.lenMax) || 0;
  const min = Number(task && task.lenMin) || 0;
  if (!max) return raw;
  const plain = htmlToPlain(convert(raw).html);
  if (Array.from(plain).length <= max) return raw;

  let text = String(raw).trimEnd();
  let head = Array.from(text).slice(0, max).join("");
  // 1) последний конец предложения в пределах лимита
  const re = /[.!?…](?=\s|$)/gu;
  let last = -1, m;
  while ((m = re.exec(head))) last = m.index + 1;
  const floor = Math.max(min, Math.floor(max * 0.6));
  if (last > 0 && Array.from(head.slice(0, last)).length >= floor) head = head.slice(0, last);
  else {
    const sp = head.lastIndexOf(" ");
    head = sp > 0 ? head.slice(0, sp) : head;
  }
  head = head.replace(/[\s,;:—–-]+$/u, "").trimEnd();
  head = head.replace(/\s*\[\[\d+\]\]\s*$/u, "").trimEnd();
  if (!head) return raw;
  if (Array.from(htmlToPlain(convert(head).html)).length < min) return raw;
  return head;
}
