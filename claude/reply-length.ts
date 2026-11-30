#!/usr/bin/env bun
/**
 * UserPromptSubmit hook: puts the word count of Claude's last reply, with the "Short replies" caps
 * from claude/CLAUDE.md, next to every message Igor sends. Rules at the top of a long session fade,
 * and a count next to the newest message keeps them in view.
 */

const DEFAULT_CAP = 50;
const EXPLANATION_CAP = 80;
const TAIL_BYTES = 16 * 1024 * 1024;

type Block = { type: string; text?: string };
type Entry = {
  type?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  message?: { content?: string | Block[] };
};

/** Words of prose: code blocks and link URLs don't count, and neither do bullets on their own. */
function countWords(text: string): number {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** The text of a message Igor typed, or null for a tool result. */
function promptText(entry: Entry): string | null {
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.some((block) => block.type === "tool_result")) return null;
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n");
}

/** Words in the reply that ended the previous turn: the text after its last tool call. */
async function lastReplyWords(transcriptPath: string, prompt: string): Promise<number | null> {
  const file = Bun.file(transcriptPath);
  const start = Math.max(0, file.size - TAIL_BYTES);
  const lines = (await file.slice(start).text()).split("\n");
  if (start > 0) lines.shift();
  const current = prompt.trim();
  let words = 0;
  let found = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry: Entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (entry.isSidechain || entry.isMeta) continue;
    if (entry.type === "assistant") {
      const content = entry.message?.content;
      const blocks = Array.isArray(content) ? content : [];
      for (let j = blocks.length - 1; j >= 0; j--) {
        if (blocks[j].type === "text") {
          words += countWords(blocks[j].text ?? "");
          found = true;
        } else if (blocks[j].type === "tool_use" && found) {
          return words;
        }
      }
    } else if (entry.type === "user") {
      if (found) return words;
      const text = promptText(entry);
      // The message being sent may already be in the transcript; any earlier one means the last
      // turn ended without a reply.
      if (text !== null && !(current && text.includes(current))) return null;
    }
  }
  return found ? words : null;
}

const caps = `Caps from "Short replies" in ~/.claude/CLAUDE.md: ${DEFAULT_CAP} words by default, ${EXPLANATION_CAP} for an explanation, more only for a report Igor asked for.`;

function reminder(words: number | null): string {
  if (words === null) return caps;
  if (words > EXPLANATION_CAP) {
    return `Your last reply was ${words} words, over both caps unless Igor asked for a report. Make this one shorter. ${caps}`;
  }
  if (words > DEFAULT_CAP) {
    return `Your last reply was ${words} words, over the default cap and fine only for an explanation. ${caps}`;
  }
  return `Your last reply was ${words} words. ${caps}`;
}

let words: number | null = null;
try {
  const input = await Bun.stdin.json();
  words = await lastReplyWords(input.transcript_path, input.prompt ?? "");
} catch {
  // No transcript yet, or an unreadable one: the caps still go out.
}
console.log(
  JSON.stringify({
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: reminder(words) },
  }),
);
