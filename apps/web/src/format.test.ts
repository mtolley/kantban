import { describe, expect, test } from "vitest";
import { dropBefore, duration, median } from "./format.ts";
import { eventParser, retryDelay } from "./live.ts";

const [M, H, D] = [60_000, 3_600_000, 86_400_000];

describe("Durations", () => {
  test("show their two largest units", () => {
    expect([30_000, 12 * M, 5 * H, 5 * H + 10 * M, 3 * D + 4 * H + 5 * M, 3 * D, 40 * D + 5 * H].map(duration)).toEqual([
      "under a minute", "12m", "5h", "5h 10m", "3d 4h", "3d", "40d",
    ]);
  });
});

describe("The median", () => {
  test("is the middle value, or the mean of the middle two", () => {
    expect([median([]), median([5]), median([9, 1, 5]), median([1, 9, 3, 5])]).toEqual([null, 5, 5, 4]);
  });
});

describe("Dropping a Work Item among the cards of a Column", () => {
  const cards = [{ id: "a", middle: 100 }, { id: "b", middle: 200 }];
  test("lands before the first card whose middle is below the pointer, or at the bottom", () => {
    expect([dropBefore(50, cards), dropBefore(150, cards), dropBefore(250, cards), dropBefore(10, [])]).toEqual(["a", "b", null, null]);
  });
});

describe("Reading the event stream", () => {
  test("yields events as they complete, however the text is cut up", () => {
    const parse = eventParser();
    const text = 'event: ready\ndata: {}\n\n: heartbeat\n\nevent: changed\ndata: {"position":7}\n\nevent: acc';
    const events = [...parse(text.slice(0, 9)), ...parse(text.slice(9, 40)), ...parse(text.slice(40))];
    expect([events, parse('essEnded\ndata: {}\n\n')]).toEqual([
      [{ event: "ready", data: {} }, { event: "changed", data: { position: 7 } }],
      [{ event: "accessEnded", data: {} }],
    ]);
  });

  test("reconnects after 1s, doubling up to 15s", () => {
    expect([0, 1, 2, 3, 4, 9].map(retryDelay)).toEqual([1000, 2000, 4000, 8000, 15_000, 15_000]);
  });
});
