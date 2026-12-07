import { expect, test } from "bun:test";
import { isThird, needsTools } from "./guard-agent-brief.ts";

test("【道具】の行が無ければ促す", () => {
  expect(needsTools({ subagent_type: "general-purpose", prompt: "調べて" })).toBe(true);
  expect(needsTools({ prompt: "調べて" })).toBe(true);
  expect(needsTools({ subagent_type: "reviewer", prompt: "diff を見て" })).toBe(true);
});

test("【道具】の行があるか、読むだけの型なら促さない", () => {
  expect(needsTools({ subagent_type: "general-purpose", prompt: "【目的】x\n【道具】作業ディレクトリは /a" })).toBe(false);
  expect(needsTools({ subagent_type: "Explore", prompt: "探して" })).toBe(false);
  expect(needsTools({ subagent_type: "fork", prompt: "続けて" })).toBe(false);
});

test("30 秒以内の 3 本目だけ §0 を返す", () => {
  const now = 100_000;
  expect(isThird([now - 1000, now], now)).toBe(false);
  expect(isThird([now - 2000, now - 1000, now], now)).toBe(true);
  expect(isThird([now - 3000, now - 2000, now - 1000, now], now)).toBe(false);
  expect(isThird([now - 60_000, now - 1000, now], now)).toBe(false);
});
