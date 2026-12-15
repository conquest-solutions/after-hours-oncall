import { describe, expect, it } from "vitest";
import { labelDates, parseTab, shiftAt, shiftMembers, shifts, uncoveredWeekends } from "../src/schedule";

// Same shape as the real "2026" tab: left group, a blank column, then the tech group.
const header = ["2026 On-Call ", "Peter", "Open", "Jeremiah", "Lou", "Julian", "Brandon", "", "Joe W", "Tim", "Charles", "Patrick", "Tom ", "Dylan"];
const row = (label: string, techCol: string | null, leftCol = "Lou") => {
  const r: string[] = new Array(header.length).fill("");
  r[0] = label;
  r[header.indexOf(leftCol)] = "x";
  if (techCol) r[header.findIndex((h) => h.trim() === techCol)] = "X";
  return r;
};

describe("labelDates", () => {
  it("reads every label style in the sheet", () => {
    expect(labelDates("Jan 3-4", 2026)).toEqual(["2026-01-03", "2026-01-04"]);
    expect(labelDates("Jan 31-Feb 1", 2026)).toEqual(["2026-01-31", "2026-02-01"]);
    expect(labelDates("Memorial Day - May 25", 2026)).toEqual(["2026-05-25"]);
    expect(labelDates("Labor Day Sept 7", 2026)).toEqual(["2026-09-07"]);
    expect(labelDates("Thanksgiving - Nov 26-27", 2026)).toEqual(["2026-11-26", "2026-11-27"]);
    expect(labelDates("June 6-7", 2026)).toEqual(["2026-06-06", "2026-06-07"]);
    expect(labelDates("New Years Day ", 2026)).toEqual(["2026-01-01"]);
    expect(labelDates("Christmas Day - Dec 25", 2026)).toEqual(["2026-12-25"]);
  });
});

describe("parseTab", () => {
  const values = [
    header,
    [],
    row("New Years Day ", "Tom"),
    row("Jan 3-4", "Dylan"),
    row("Thanksgiving - Nov 26-27", "Dylan"),
    row("Nov 28-29", "Tim"),
    row("Dec 12-13", "Tim"),
    row("Dec 19-20", null),
    [],
    ["", "6", "4", "8", "16", "11", "2", "", "0", "8", "4", "18", "7", "10"], // totals row
  ];
  const p = parseTab("2026", values);

  it("reads the help desk tech and the field tech, with extensions", () => {
    expect(p.entries[0]).toMatchObject({ label: "New Years Day", tech: "Tom", ext: "3001", fieldTech: "Lou", fieldExt: "1005" });
    expect(p.entries[1]).toMatchObject({ dates: ["2026-01-03", "2026-01-04"], tech: "Dylan", ext: "3007" });
  });
  it("'Open' in the field group means no field tech, without a warning", () => {
    const q = parseTab("2026", [header, row("Feb 14-15", "Patrick", "Open")]);
    expect(q.entries[0]).toMatchObject({ ext: "3006", fieldTech: null, fieldExt: null });
    expect(q.warnings).toEqual([]);
    expect(shiftMembers(shifts(q.entries)[1])).toEqual(["3006"]);
  });
  it("both techs are ring group members", () => {
    expect(shiftMembers(shifts(p.entries).find((s) => s.date === "2026-01-03")!)).toEqual(["3007", "1005"]);
  });
  it("warns about a row with no tech and skips the totals row", () => {
    expect(p.warnings).toContain('"Dec 19-20": no tech marked');
    expect(p.entries.find((e) => e.label === "Dec 19-20")?.ext).toBeNull();
    expect(p.entries).toHaveLength(6);
  });

  const all = shifts(p.entries);
  it("adds the Friday evening before a weekend row", () => {
    expect(all.find((s) => s.date === "2026-12-11")).toMatchObject({ start: 17 * 60, end: 22 * 60, ext: "3003" });
  });
  it("a holiday row wins over the derived Friday (Thanksgiving Friday stays 8 AM)", () => {
    expect(all.find((s) => s.date === "2026-11-27")).toMatchObject({ start: 8 * 60, ext: "3007" });
  });
  it("finds the shift in progress, in Eastern time", () => {
    // Sat Dec 12 2026, 9:00 AM EST = 14:00 UTC
    expect(shiftAt(all, new Date("2026-12-12T14:00:00Z"))).toMatchObject({ date: "2026-12-12", ext: "3003" });
    // Fri Dec 11, 6 PM EST = 23:00 UTC
    expect(shiftAt(all, new Date("2026-12-11T23:00:00Z"))).toMatchObject({ date: "2026-12-11", ext: "3003" });
    // Fri Dec 11, 4 PM EST: business hours, no shift
    expect(shiftAt(all, new Date("2026-12-11T21:00:00Z"))).toBeNull();
    // Sat Dec 12, 10:30 PM EST: overnight, no shift
    expect(shiftAt(all, new Date("2026-12-13T03:30:00Z"))).toBeNull();
  });
  it("lists weekends with no row", () => {
    expect(uncoveredWeekends(all, 2026)).toContain("2026-06-13");
    expect(uncoveredWeekends(all, 2026)).not.toContain("2026-01-03");
  });
});

describe("2027 field tech column", () => {
  it("maps Armondo (column C) to 1002", () => {
    const hdr = ["2027 On-Call ", "Peter", "Armondo", "Jeremiah", "Lou", "Julian", "Brandon", "", "Joe W", "Tim", "Charles", "Patrick", "Tom ", "Dylan"];
    const p = parseTab("2027", [hdr, [], ["Jan 2-3", "", "x", "", "", "", "", "", "", "x"]]);
    expect(p.warnings).toEqual([]);
    expect(p.entries[0]).toMatchObject({ fieldTech: "Armondo", fieldExt: "1002", ext: "3003" });
  });
});

import { stretchAt, stretches } from "../src/schedule";

describe("stretches", () => {
  const hdr = ["2027 On-Call ", "Peter", "Armando", "Jeremiah", "Lou", "Julian", "Brandon", "", "Joe W", "Tim", "Charles", "Patrick", "Tom ", "Dylan"];
  const row = (label: string, field: number, tech: number) => {
    const r = Array(14).fill("");
    r[0] = label; r[field] = "x"; r[tech] = "x";
    return r;
  };
  it("joins Friday evening, the weekend, and an adjacent holiday with the same techs", () => {
    const p = parseTab("2027", [hdr, [],
      row("Christmas (observed) - Dec 24", 5, 9), row("Dec 25-26", 5, 9), // same techs: one stretch Fri 8 AM–Sun 10 PM
      row("Jan 9-10", 5, 9), row("Jan 16-17", 3, 12), // different weekends, separate stretches
    ]);
    const st = stretches(shifts(p.entries));
    expect(st.map((s) => [s.date, s.start, s.endDate, s.end, s.ext, s.fieldExt])).toEqual([
      ["2027-01-08", 1020, "2027-01-10", 1320, "3003", "1010"],
      ["2027-01-15", 1020, "2027-01-17", 1320, "3001", "1004"],
      ["2027-12-24", 480, "2027-12-26", 1320, "3003", "1010"],
    ]);
    expect(st[2].label).toBe("Christmas (observed) - Dec 24 + Dec 25-26");
  });
  it("splits when the techs change from one day to the next", () => {
    const p = parseTab("2027", [hdr, [], row("Thanksgiving - Nov 25-26", 5, 9), row("Nov 27-28", 3, 12)]);
    const st = stretches(shifts(p.entries));
    expect(st.map((s) => `${s.date}..${s.endDate} ${s.ext}`)).toEqual(["2027-11-25..2027-11-26 3003", "2027-11-27..2027-11-28 3001"]);
  });
  it("counts the nights inside a stretch as in it, and not before/after", () => {
    const p = parseTab("2027", [hdr, [], row("Jan 9-10", 5, 9)]);
    const st = stretches(shifts(p.entries));
    expect(stretchAt(st, new Date("2027-01-08T21:59:00Z"))).toBeNull(); // Fri 4:59 PM ET
    expect(stretchAt(st, new Date("2027-01-09T07:00:00Z"))?.ext).toBe("3003"); // Sat 2 AM ET
    expect(stretchAt(st, new Date("2027-01-11T02:59:00Z"))?.ext).toBe("3003"); // Sun 9:59 PM ET
    expect(stretchAt(st, new Date("2027-01-11T03:00:00Z"))).toBeNull(); // Sun 10 PM ET
  });
});
