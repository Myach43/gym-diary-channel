import fs from "fs";
const read = (f) => fs.readFileSync("content/" + f, "utf8");
const c = { style: read("style.md"), rules: read("rules.md"), people: read("people.md"), features: read("features.md") };
const sys = [
  "Ты пишешь посты для Telegram-канала «Железный дневник». Ниже — стиль, правила и разрешённые имена. Соблюдай их безусловно.",
  "=== STYLE ===\n" + c.style,
  "=== RULES ===\n" + c.rules,
  "=== PEOPLE ===\n" + c.people,
  "=== FEATURES ===\n" + c.features,
].join("\n\n");
const tiny = "Скажи ровно одно слово: привет";
const tip = "Напиши короткий совет «как вести дневник тренировок» для канала. Опирайся ТОЛЬКО на возможности приложения из документации FEATURES. Одна конкретная мысль, без выдуманных функций. Первая строка — жирный лид (**…**): одна короткая фраза до 90 знаков, без имени автора. Детали — ниже. Эмодзи — по желанию, не больше 2, только в самом начале поста. Жирным — лид и до 2 фрагментов с цифрами/главным выводом внутри (всего не больше 3). Ссылку НЕ пиши. 400–1100 знаков.";
const cases = [
  ["A_tiny", [{ role: "user", content: tiny }]],
  ["B_sys_short", [{ role: "system", content: sys }, { role: "user", content: tiny }]],
  ["C_sys_long", [{ role: "system", content: sys }, { role: "user", content: tip }]],
  ["D_usershort", [{ role: "user", content: "Ты пишешь посты для Telegram-канала. " + c.style.slice(0, 1500) + "\n" + tiny }]],
  ["E_sys_norules", [{ role: "system", content: "Ты пишешь посты. Стиль:\n" + c.style.slice(0, 1500) }, { role: "user", content: tiny }]],
];
for (const [name, messages] of cases) {
  const body = JSON.stringify({ model: "openai", messages });
  const t0 = Date.now();
  try {
    const res = await fetch("https://text.pollinations.ai/openai", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
      signal: AbortSignal.timeout(80000),
    });
    const txt = await res.text();
    console.log(name, "chars", body.length, "status", res.status, "ms", Date.now() - t0, "body", txt.slice(0, 450).replace(/\n/g, " "));
  } catch (e) {
    console.log(name, "chars", body.length, "ERR", String(e && e.message || e).slice(0, 200), "ms", Date.now() - t0);
  }
}
