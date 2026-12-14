// stall.mjs — не застревать на одной статье.
// Если исследование дважды не прошло гейты, просить у модели тот же текст бессмысленно:
// помечаем статью использованной, и следующий проход возьмёт другую.
// Только чистые функции: state меняем в памяти, запись на диск — дело вызывающего.

export function shouldSkipTask(task, n) {
  return Boolean(task && task.type === "research" && Number(n) >= 2);
}

// Помечает статью использованной так же, как consume():
// ключи paper и analog уходят в хвост seen_research, счётчик неудач снимается.
// Возвращает только реально добавленные ключи (уже имеющиеся не дублируются).
export function skipTask(state, task) {
  if (!state || !task) return [];
  const want = [task.paper && task.paper.key, task.analog && task.analog.key]
    .filter(Boolean)
    .map(String);
  const seen = Array.isArray(state.seen_research) ? state.seen_research.slice() : [];
  const have = new Set(seen);
  const added = [];
  for (const k of want) {
    if (have.has(k)) continue;
    have.add(k);
    added.push(k);
  }
  state.seen_research = [...seen, ...added].slice(-200);
  if (state.failures && typeof state.failures === "object") delete state.failures[task.key];
  return added;
}
