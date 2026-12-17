import { describe, expect, it } from "vitest";
import { shiftAt, shiftMembers, shifts, stretchAt, stretches, type ScheduleEntry } from "../src/schedule";

const days = (a: string, b: string) => {
  const out: string[] = [];
  for (let d = new Date(`${a}T12:00:00Z`); d.toISOString().slice(0, 10) <= b; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};
const e = (label: string, from: string, to: string, ext: string | null, fieldExt: string | null = "1005"): ScheduleEntry => ({
  label, dates: days(from, to), tech: ext ? `T${ext}` : null, ext, fieldTech: fieldExt ? `F${fieldExt}` : null, fieldExt,
});

describe("shifts", () => {
  const all = shifts([
    e("Weekend", "2026-12-12", "2026-12-13", "3003"),
    e("Thanksgiving", "2026-11-26", "2026-11-27", "3007"),
    e("Weekend", "2026-11-28", "2026-11-29", "3003"),
    e("Weekend", "2026-02-14", "2026-02-15", "3006", null),
  ]);
  it("both techs are ring group members; no field tech is fine", () => {
    expect(shiftMembers(all.find((s) => s.date === "2026-12-12")!)).toEqual(["3003", "1005"]);
    expect(shiftMembers(all.find((s) => s.date === "2026-02-14")!)).toEqual(["3006"]);
  });
  it("adds the Friday evening before a weekend", () => {
    expect(all.find((s) => s.date === "2026-12-11")).toMatchObject({ start: 17 * 60, end: 21 * 60, ext: "3003" });
  });
  it("a holiday wins over the derived Friday (Thanksgiving Friday stays 9 AM)", () => {
    expect(all.find((s) => s.date === "2026-11-27")).toMatchObject({ start: 9 * 60, ext: "3007" });
  });
  it("finds the shift in progress, in Eastern time", () => {
    expect(shiftAt(all, new Date("2026-12-12T13:59:00Z"))).toBeNull(); // Sat 8:59 AM: overnight
    expect(shiftAt(all, new Date("2026-12-12T14:00:00Z"))).toMatchObject({ date: "2026-12-12", ext: "3003" }); // Sat 9 AM
    expect(shiftAt(all, new Date("2026-12-11T23:00:00Z"))).toMatchObject({ date: "2026-12-11", ext: "3003" }); // Fri 6 PM
    expect(shiftAt(all, new Date("2026-12-11T21:00:00Z"))).toBeNull(); // Fri 4 PM: business hours
    expect(shiftAt(all, new Date("2026-12-13T02:00:00Z"))).toBeNull(); // Sat 9 PM: overnight
  });
});

describe("stretches", () => {
  it("joins Friday evening, the weekend, and an adjacent holiday with the same techs", () => {
    const st = stretches(shifts([
      e("Christmas (observed)", "2027-12-24", "2027-12-24", "3003", "1010"), e("Weekend", "2027-12-25", "2027-12-26", "3003", "1010"),
      e("Weekend", "2027-01-09", "2027-01-10", "3003", "1010"), e("Weekend", "2027-01-16", "2027-01-17", "3001", "1004"),
    ]));
    expect(st.map((s) => [s.date, s.start, s.endDate, s.end, s.ext, s.fieldExt])).toEqual([
      ["2027-01-08", 1020, "2027-01-10", 1260, "3003", "1010"],
      ["2027-01-15", 1020, "2027-01-17", 1260, "3001", "1004"],
      ["2027-12-24", 540, "2027-12-26", 1260, "3003", "1010"],
    ]);
    expect(st[2].label).toBe("Christmas (observed) + Weekend");
  });
  it("splits when the techs change from one day to the next", () => {
    const st = stretches(shifts([e("Thanksgiving", "2027-11-25", "2027-11-26", "3003", "1010"), e("Weekend", "2027-11-27", "2027-11-28", "3001", "1004")]));
    expect(st.map((s) => `${s.date}..${s.endDate} ${s.ext}`)).toEqual(["2027-11-25..2027-11-26 3003", "2027-11-27..2027-11-28 3001"]);
  });
  it("counts the nights inside a stretch as in it, and not before/after", () => {
    const st = stretches(shifts([e("Weekend", "2027-01-09", "2027-01-10", "3003", "1010")]));
    expect(stretchAt(st, new Date("2027-01-08T21:59:00Z"))).toBeNull(); // Fri 4:59 PM ET
    expect(stretchAt(st, new Date("2027-01-09T07:00:00Z"))?.ext).toBe("3003"); // Sat 2 AM ET
    expect(stretchAt(st, new Date("2027-01-11T01:59:00Z"))?.ext).toBe("3003"); // Sun 8:59 PM ET
    expect(stretchAt(st, new Date("2027-01-11T02:00:00Z"))).toBeNull(); // Sun 9 PM ET
  });
});
