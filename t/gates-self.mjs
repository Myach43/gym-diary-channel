import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fitLength, convert, htmlToPlain } from "../src/format.mjs";
import { shouldSkipTask, skipTask } from "../src/stall.mjs";
import { taskPrompt, repairPrompt } from "../src/prompts.mjs";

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

const draftAt = mainSrc.indexOf("Черновик не прошёл гейты");
const skipAt = mainSrc.indexOf("shouldSkipTask(task, n)");
const pauseAt = mainSrc.indexOf("if (n >= 4)");
ok("main.mjs зовёт shouldSkipTask", skipAt > 0, "индекс " + skipAt);
ok("пропуск статьи стоит до паузы 6 часов", skipAt > draftAt && pauseAt > skipAt, draftAt + " < " + skipAt + " < " + pauseAt);

const researchPrompt = taskPrompt({ type: "research", paper: { title: "Т", journal: "Ж", date: "2026-01-01", abstract: "А" }, analog: null }, {}, []);
ok("в промпте research запрещена конструкция «не X, а Y»", researchPrompt.includes("Не используй конструкцию «не X, а Y»"), String(researchPrompt.length));
const repaired = repairPrompt("черновик", ["конструкция «не X, а Y»"]);
ok("repairPrompt объясняет, как переписать", repaired.includes("перепиши эти места утвердительно"), String(repaired.length));
const repairedOther = repairPrompt("черновик", ["длина 3000 больше потолка 2600"]);
ok("repairPrompt без такой ошибки подсказку не добавляет", !repairedOther.includes("перепиши эти места утвердительно"), String(repairedOther.length));

// Кнопка «Открыть дневник» ведёт в Mini App самого дневника (основной бот @gym_diary_43_bot).
const appTg = /const APP_TG = "https:\/\/t\.me\/gym_diary_43_bot\?startapp=channel";/.test(mainSrc);
const oldBot = fs.readdirSync(path.join(ROOT, "src")).some((f) => /Zhelezny43bot/.test(fs.readFileSync(path.join(ROOT, "src", f), "utf8")));
ok("APP_TG ведёт на @gym_diary_43_bot?startapp", appTg && !oldBot, "старое имя в src: " + (oldBot ? "есть" : "нет"));

if (bad) { console.log("!!! ПРОВАЛОВ: " + bad); process.exit(1); }
console.log("ВСЁ ЗЕЛЕНО");
