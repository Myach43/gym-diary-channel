import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fitLength, convert, htmlToPlain, runGates, wordNumbers, hasSampleSizeRu, hasSampleSizeEn } from "../src/format.mjs";
import { shouldSkipTask, skipTask } from "../src/stall.mjs";
import { taskPrompt, repairPrompt, MAX_TOKENS } from "../src/prompts.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bad = 0;
const ok = (name, cond, info) => {
  if (cond) console.log("  OK   " + name + (info ? " — " + info : ""));
  else { bad++; console.log("  FAIL " + name + (info ? " — " + info : "")); }
};
const len = (s) => Array.from(htmlToPlain(convert(s).html)).length;

const video = { lenMin: 50, lenMax: 500 };
const long = "У Владимира Олефиренко вышло новое видео. " + "В нём разбирают технику приседа и ошибки новичков. ".repeat(20);
const trimmed = fitLength(long, video);
ok("длинный пост обрезан до потолка", len(trimmed) <= 500, String(len(trimmed)));
ok("обрезка кончается на границе предложения", /[.!?…]$/.test(trimmed.trim()), trimmed.slice(-12));
ok("короткий пост не тронут", fitLength("Короткий пост.", video) === "Короткий пост.", "");
ok("не уходит ниже минимума", len(fitLength(long, { lenMin: 50, lenMax: 60 })) >= 50, "");
// Маркер стоит внутри окна обрезки: иначе тест ничего не доказывает.
const P = "слово ".repeat(17) + "три";                 // ровно 105 знаков, без точек
const withMarker = P + "[[3]]" + " " + "слово ".repeat(10);
ok("маркер попадает в окно обрезки", withMarker.slice(0, 112).includes("[[3]]"), "");
const cutMarker = fitLength(withMarker, { lenMin: 50, lenMax: 112 });
ok("висячий маркер ссылки снят", cutMarker === P && !/\[\[\d+\]\]$/.test(cutMarker), String(cutMarker.length));

const mainSrc = fs.readFileSync(path.join(ROOT, "src/main.mjs"), "utf8");
ok("потолок видео 500 не меньше чем в двух местах", (mainSrc.match(/lenMax: 500/g) || []).length >= 2, String((mainSrc.match(/lenMax: 500/g) || []).length));
ok("обрезка подключена в main.mjs", /fitIfLong/.test(mainSrc) && /fitLength/.test(mainSrc), "");
const promptSrc = fs.readFileSync(path.join(ROOT, "src/prompts.mjs"), "utf8");
ok("промпт видео просит до 450", /До 450 знаков/.test(promptSrc), "");

// --- stall.mjs: после двух провалов гейтов статья меняется, а не крутится по кругу ---
const research = { type: "research", key: "research:pmid:1", paper: { key: "pmid:1" }, analog: { key: "pmid:2" } };
ok("research при 1 неудаче ещё пробуем", shouldSkipTask(research, 1) === false, "n=1");
ok("research при 2 неудачах пропускаем", shouldSkipTask(research, 2) === true, "n=2");
ok("research при 3 неудачах пропускаем", shouldSkipTask(research, 3) === true, "n=3");
ok("видео не пропускаем", shouldSkipTask({ type: "video", key: "yt:1" }, 9) === false, "n=9");
ok("дайджест не пропускаем", shouldSkipTask({ type: "digest", key: "digest:1" }, 9) === false, "n=9");
ok("пустая задача не роняет", shouldSkipTask(null, 9) === false, "task=null");

const st = { seen_research: ["pmid:0"], failures: { "research:pmid:1": 3, "yt:1": 1 } };
const added = skipTask(st, research);
ok("skipTask пометил paper и analog", added.join(",") === "pmid:1,pmid:2", added.join(","));
ok("skipTask дописал ключи в хвост seen_research", st.seen_research.join(",") === "pmid:0,pmid:1,pmid:2", String(st.seen_research.length));
ok("skipTask снял счётчик неудач задачи", !("research:pmid:1" in st.failures), "осталось " + Object.keys(st.failures).length);
const repeat = skipTask(st, research);
ok("повторный skipTask не дублирует ключи", repeat.length === 0 && st.seen_research.length === 3, "добавлено " + repeat.length);
const many = { seen_research: Array.from({ length: 199 }, (_, i) => "old" + i), failures: {} };
skipTask(many, research);
ok("skipTask держит хвост в 200", many.seen_research.length === 200 && many.seen_research[199] === "pmid:2", String(many.seen_research.length));

const skipAt = mainSrc.indexOf("shouldSkipTask(task, n)");
const pauseAt = mainSrc.indexOf("n >= 4");
ok("main.mjs зовёт shouldSkipTask", skipAt > 0, "индекс " + skipAt);
ok("пропуск статьи считается до паузы 6 часов", skipAt > 0 && pauseAt > skipAt, skipAt + " < " + pauseAt);
ok("уведомление о гейте короткое, без черновика", !mainSrc.includes("Черновик не прошёл гейты") && !/notify\([^)]*draft/.test(mainSrc), "");
ok("уведомления о гейтах с общим троттлом", mainSrc.includes("last_gate_notify_at") && mainSrc.includes("6 * 3600 * 1000"), "");
ok("main.mjs разрешает числа прописью из источника", mainSrc.includes("wordNumbers(s)"), "");

// Cloudflare Workers AI по умолчанию отдаёт 256 токенов — просим больше на все вызовы.
const promptSrcAll = fs.readFileSync(path.join(ROOT, "src/prompts.mjs"), "utf8");
ok("модель просит max_tokens >= 1500", MAX_TOKENS >= 1500, String(MAX_TOKENS));
ok("max_tokens уходит в теле запроса", /max_tokens:\s*MAX_TOKENS/.test(promptSrcAll), "");
const researchPrompt = taskPrompt({ type: "research", paper: { title: "Т", journal: "Ж", date: "2026-01-01", abstract: "А" }, analog: null }, {}, []);
ok("в промпте research запрещена конструкция «не X, а Y»", researchPrompt.includes("Не используй конструкцию «не X, а Y»"), String(researchPrompt.length));
const repaired = repairPrompt("черновик", ["конструкция «не X, а Y»"]);
ok("repairPrompt объясняет, как переписать", repaired.includes("перепиши эти места утвердительно"), String(repaired.length));
const repairedOther = repairPrompt("черновик", ["длина 3000 больше потолка 2600"]);
ok("repairPrompt без такой ошибки подсказку не добавляет", !repairedOther.includes("перепиши эти места утвердительно"), String(repairedOther.length));
const repairedShort = repairPrompt("черновик", ["длина 593, нужно 1200–2600"]);
ok("repairPrompt про короткую длину просит детали из абстракта", repairedShort.includes("Добавь детали, которые прямо есть в абстракте"), "");
const repairedSample = repairPrompt("черновик", ["нет размера выборки (сколько человек участвовало)"]);
ok("repairPrompt про выборку просит число из абстракта", repairedSample.includes("сколько человек участвовало"), "");

// Числа прописью из англоязычных абстрактов и размер выборки.
ok("wordNumbers: Fifty-one -> 51", wordNumbers("Fifty-one perimenopausal women").has("51"), [...wordNumbers("Fifty-one perimenopausal women")].join(","));
ok("wordNumbers: Eighty-four -> 84", wordNumbers("Eighty-four women were enrolled").has("84"), "");
ok("wordNumbers: twenty-six -> 26", wordNumbers("twenty-six randomized trials").has("26"), "");
ok("wordNumbers: one hundred and twenty -> 120", wordNumbers("one hundred and twenty adults").has("120"), "");
ok("hasSampleSizeEn: 1547 patients", hasSampleSizeEn("26 randomized controlled trials involving 1547 patients"), "");
ok("hasSampleSizeEn: Fifty-one women", hasSampleSizeEn("Fifty-one perimenopausal women (Age: 46.2)"), "");
ok("hasSampleSizeEn: Eighty-four women", hasSampleSizeEn("Eighty-four women undergoing endocrine therapy were enrolled."), "");
ok("hasSampleSizeEn: n = 44", hasSampleSizeEn("Participants in the intervention group (n = 44)"), "");
ok("hasSampleSizeEn: обзор без выборки отклонён", !hasSampleSizeEn("A total of 149 records were identified, and five RCTs met the inclusion criteria."), "");
ok("hasSampleSizeRu: 51 женщина", hasSampleSizeRu("В исследовании участвовали 51 женщина."), "");
ok("hasSampleSizeRu: 84 женщины", hasSampleSizeRu("84 женщины завершили программу."), "");
ok("hasSampleSizeRu: 1547 пациентов", hasSampleSizeRu("Включили 1547 пациентов из 26 работ."), "");
ok("hasSampleSizeRu: n = 44", hasSampleSizeRu("Группа вмешательства (n = 44) занималась месяц."), "");
ok("hasSampleSizeRu: без выборки отклонён", !hasSampleSizeRu("Всего 26 исследований, программа длилась 12 недель."), "");

const researchGateTask = { type: "research", lenMin: 50, lenMax: 2600, emojiMax: 1, checkNumbers: true, numbers: new Set(["51"]) };
const draftWithSample = "**Креатин помог силе**\n\nВ исследовании участвовали 51 женщина, все занимались силовыми тренировками. Результат заметный.";
const draftNoSample = "**Креатин помог силе**\n\nУчёные провели работу и описали выводы для практики.";
ok("гейт research пропускает выборку 51", !runGates(draftWithSample, "", researchGateTask, []).errors.some((e) => e.includes("размера выборки")), runGates(draftWithSample, "", researchGateTask, []).errors.join(" | "));
ok("гейт research ловит отсутствие выборки", runGates(draftNoSample, "", researchGateTask, []).errors.some((e) => e.includes("размера выборки")), "");
const sourceSrc = fs.readFileSync(path.join(ROOT, "src/sources.mjs"), "utf8");
ok("getResearch отсеивает статьи без размера выборки", /hasSampleSizeEn\(p\.title/.test(sourceSrc), "");

// Кнопка «Открыть дневник» ведёт в Mini App самого дневника (основной бот @gym_diary_43_bot).
const appTg = /const APP_TG = "https:\/\/t\.me\/gym_diary_43_bot\?startapp=channel";/.test(mainSrc);
const oldBot = fs.readdirSync(path.join(ROOT, "src")).some((f) => /Zhelezny43bot/.test(fs.readFileSync(path.join(ROOT, "src", f), "utf8")));
ok("APP_TG ведёт на @gym_diary_43_bot?startapp", appTg && !oldBot, "старое имя в src: " + (oldBot ? "есть" : "нет"));

if (bad) { console.log("!!! ПРОВАЛОВ: " + bad); process.exit(1); }
console.log("ВСЁ ЗЕЛЕНО");
