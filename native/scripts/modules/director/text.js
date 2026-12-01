const DEFEND_CONTEXT_WORDS = [
  "hold", "defend", "open", "depart", "leav", "wait", "door", "gate", "lift",
  "elev", "heli", "boat", "train", "nuke", "bridge", "tele", "resist", "survive",
  "clear", "break", "activat",
];
const STAGE_PREFIX_WORDS = ["stage", "level", "lvl", "act", "part", "round", "phase"];

export function stripQuotes(s) {
  const t = (s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function isPrecededByStageWord(lower, numStart) {
  let end = numStart - 1;
  while (
    end >= 0 &&
    (lower[end] === " " || lower[end] === ":" || lower[end] === "#" || lower[end] === "-")
  ) {
    end--;
  }
  if (end < 0) return false;
  let start = end;
  while (start > 0 && /[a-z]/.test(lower[start - 1])) start--;
  const word = lower.slice(start, end + 1);
  return STAGE_PREFIX_WORDS.includes(word);
}

export function parseDefendSecondsFromText(msg) {
  if (!msg) return 0;
  const lower = String(msg).toLowerCase();
  const len = lower.length;
  const hasContextWord = DEFEND_CONTEXT_WORDS.some((w) => lower.includes(w));

  let pos = 0;
  while (pos < len) {
    if (lower[pos] < "0" || lower[pos] > "9") {
      pos++;
      continue;
    }
    const numStart = pos;
    let val = 0;
    while (pos < len && lower[pos] >= "0" && lower[pos] <= "9") {
      val = val * 10 + (lower.charCodeAt(pos) - 48);
      pos++;
    }
    if (val < 2 || val > 300) continue;

    let after = pos;
    while (after < len && (lower[after] === " " || lower[after] === "\t")) after++;

    if (after < len) {
      if (
        lower[after] === "%" ||
        (lower[after] === "h" && after + 1 < len && lower[after + 1] === "p")
      ) {
        continue;
      }
    }

    let hasSecUnit = false;
    if (after < len && lower[after] === "s") {
      const next = after + 1;
      if (next >= len || !/[a-z]/.test(lower[next])) {
        hasSecUnit = true;
      } else if (lower.startsWith("sec", after)) {
        hasSecUnit = true;
      }
    }
    if (hasSecUnit) return val;

    if (hasContextWord && !isPrecededByStageWord(lower, numStart)) {
      return val;
    }
  }
  return 0;
}

export function sanitizeDefendLabel(input, maxLen = 48) {
  let out = "";
  for (const ch of String(input || "")) {
    if (out.length >= maxLen) break;
    let c = ch;
    if (c === "\r" || c === "\n" || c === "\t") c = " ";
    if (c === " " && (out.length === 0 || out.endsWith(" "))) continue;
    out += c;
  }
  out = out.trim();
  return out.length > 0 ? out : "DEFEND";
}
