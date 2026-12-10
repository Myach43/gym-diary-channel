import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fitLength, convert, htmlToPlain } from "../src/format.mjs";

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

if (bad) { console.log("!!! ПРОВАЛОВ: " + bad); process.exit(1); }
console.log("ВСЁ ЗЕЛЕНО");
