// prompts.mjs — промпты и вызов модели Pollinations (legacy endpoint, без ключа).
import { sleep } from "./sources.mjs";

const MODEL_URL = "https://text.pollinations.ai/openai";

export function buildSystem(c, type) {
  const parts = [
    "Ты пишешь посты для Telegram-канала «Железный дневник». Ниже — стиль, правила и разрешённые имена. Соблюдай их безусловно.",
    "=== STYLE ===\n" + c.style,
    "=== RULES ===\n" + c.rules,
    "=== PEOPLE ===\n" + c.people,
  ];
  if (type === "feature" || type === "tip") parts.push("=== FEATURES ===\n" + c.features);
  return parts.join("\n\n");
}

export function taskPrompt(task, c, people) {
  if (task.type === "expertise") {
    const author = people.includes(task.authorForm) ? task.authorForm : "канал «ЖЖГИСЬ» (имя автора не указано — не выдумывай)";
    return `Вот пост канала «ЖЖГИСЬ» от ${task.date}. Это единственные факты, ничего кроме них не используй:
"""
${task.sourceText}
"""
Напиши пост для «Железного дневника»:
- Начни с автора: ${author}. Эту форму — дословно.
- Возьми 2–4 конкретных числа из фактов выше, дословно. Не выдумывай числа.
- Одна мысль: зачем это человеку, который ведёт дневник тренировок и еды.
- Спокойный тон, без восклицаний, без «друзья», без призывов подписаться.
- Ссылку НЕ пиши — скрипт добавит её сам в конце.
- Объём 400–1100 знаков, 1–2 эмодзи, жирным только цифры и главный вывод (не больше 3 фрагментов).`;
  }
  if (task.type === "video") {
    return `Канал: «${task.channel}». Автор: ${task.person}.
Заголовок видео: ${task.title}
Описание видео: ${task.description}
Напиши строго по шаблону, одной строкой:
У ${task.person} из «${task.channel}» вышло новое видео. В видео говорится о {тема}. Советую посмотреть.
Тема — одна короткая фраза из заголовка и описания. Без спойлеров: не пересказывай вывод, не пиши «оказалось», «доказал», «выяснил», «итог».
Ровно 1 эмодзи. Ссылку НЕ пиши. До 300 знаков.`;
  }
  if (task.type === "digest") {
    const list = task.items.map((it, i) => `${i + 1}. ${it.title} — ${it.source || ""}`).join("\n");
    return `Вот ${task.items.length} новостей (заголовок — источник):
${list}
Напиши дайджест недели:
- Первая строка — одно короткое вступление (одна фраза).
- Затем ровно ${task.items.length} строк. Каждая начинается с «• » и содержит один факт из соответствующего заголовка, своими словами, без домыслов и оценок.
- Порядок новостей сохрани. Ссылки НЕ пиши — скрипт подставит их сам.
- Ровно 1 эмодзи (во вступлении). Без жирного и курсива. До 1500 знаков.`;
  }
  if (task.type === "feature") {
    return `Функция приложения «Железный дневник»: ${task.title}
Описание из документации (единственный источник фактов):
"""
${task.sourceText}
"""
Напиши пост: что это, зачем нужно, как пользоваться за 30 секунд.
Не перечисляй все функции приложения — только эту. Не выдумывай возможности, которых нет в описании.
Ссылку НЕ пиши. 1–2 эмодзи. 400–1100 знаков.`;
  }
  if (task.type === "meme") {
    return `Материал о трендах и мемах (текст, без видео):
"""
${task.sourceText}
"""
Напиши ОДНУ фразу: о чём мем и почему в зале это узнаваемо.
Не пересказывай ролик целиком. Не выдумывай детали, которых нет в материале.
Ровно 1 эмодзи. Ссылку НЕ пиши. До 250 знаков.`;
  }
  // tip
  return `Напиши короткий совет «как вести дневник тренировок» для канала.
Опирайся ТОЛЬКО на возможности приложения из документации FEATURES. Одна конкретная мысль, без выдуманных функций.
Ссылку НЕ пиши. 1–2 эмодзи. 400–1100 знаков.`;
}

export function rewritePrompt(draft) {
  return `Перепиши черновик ниже по стилю и правилам из системного сообщения.
Сохрани все факты, числа и имя автора. Ничего нового не добавляй.
Ссылки не пиши. Верни только готовый текст поста, без пояснений.

Черновик:
"""
${draft}
"""`;
}

// Один пост = максимум два вызова (генерация + переписывание). Пауза 50с между ними — в main.
export async function callModel(messages) {
  const body = JSON.stringify({ model: "openai", messages });
  let rateUsed = false, netUsed = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(MODEL_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(75000),
      });
      if (res.status === 402 || res.status === 429) {
        if (rateUsed) throw new Error("Pollinations: лимит исчерпан (402/429)");
        rateUsed = true;
        const ra = Math.min(Math.max(Number(res.headers.get("retry-after")) || 60, 5), 75);
        await sleep(ra * 1000);
        continue;
      }
      if (!res.ok) throw new Error("Pollinations HTTP " + res.status);
      const txt = await res.text();
      let out = txt;
      try {
        const j = JSON.parse(txt);
        out = (j.choices && j.choices[0] && ((j.choices[0].message && j.choices[0].message.content) || j.choices[0].text)) || txt;
      } catch { }
      out = String(out).replace(/^```[a-z]*\s*\n?/i, "").replace(/\n?```\s*$/, "").trim();
      if (!out) throw new Error("Pollinations: пустой ответ");
      return out;
    } catch (err) {
      if (String(err.message).includes("лимит исчерпан")) throw err;
      if (netUsed >= 2) throw err;
      netUsed++;
      await sleep(60000);
    }
  }
  throw new Error("Pollinations: не удалось получить ответ");
}
