import { describe, expect, it } from "vitest";
import { basicExtract, lastQuestion, spokenEmail, yesNo } from "../src/basic";

// Shaped like the 2026-12-14 test calls (made-up caller details).
const A = "[Conquest After-Hours (8100)]";
const C = "[7705550100 (7705550100)]";
const call = (lines: [string, string][]) => lines.map(([who, t], i) => `[00:00:${String(i).padStart(2, "0")}] ${who}: ${t}`).join("\n");

describe("basic extraction", () => {
  it("normal ticket with split digits, spelled email and a note", () => {
    const d = basicExtract(call([
      [A, "Thank you for calling Conquest Solutions. Our office is currently closed... May I have your name?"],
      [C, "John Snow."],
      [A, "Thanks, John Snow. What's your company name?"],
      [C, "The Wall. 6 7 8 4 0 4"],
      [A, "What's the best callback number?"],
      [C, "0 2 2 4."],
      [A, "6 7 8 4 0 4 0 2 2 4. Is that right?"],
      [C, "Yes."],
      [A, "What's your email address?"],
      [C, "John dot snow at yahoo dot com."],
      [A, "That's J O H N dot S N O W at Y A H O O dot C O M. Is that correct?"],
      [C, "Yes."],
      [A, "Is this an emergency?"],
      [C, "No."],
      [A, "Briefly, what's going on?"],
      [C, "The printer on the second floor is jammed."],
      [A, "Is there anything else you'd like me to note on the ticket?"],
      [C, "No, it started this morning and it shows error 50."],
      [A, "Thanks. I've put in a ticket... Goodbye."],
    ]), "8100");
    expect(d.caller_name).toBe("John Snow");
    expect(d.company).toMatch(/^The Wall/);
    expect(d.email).toBe("john.snow@yahoo.com");
    expect(d.emergency_requested).toBe(false);
    expect(d.rate_accepted).toBeNull();
    expect(d.problem).toBe("The printer on the second floor is jammed");
    expect(d.notes).toMatch(/error 50/);
    expect(d.transfer_attempted).toBe(false);
  });

  it("company answer that runs into the number still yields the callback digits", () => {
    const d = basicExtract(call([
      [A, "What's your company name?"], [C, "Acme."],
      [A, "What's the best callback number?"], [C, "678 404 0224"],
    ]), "8100");
    expect(d.callback_number).toBe("6784040224");
  });

  it("emergency, rate accepted, transfer", () => {
    const d = basicExtract(call([
      [A, "May I have your name?"], [C, "Luke."],
      [A, "What's your email address?"], [C, "You already have it."],
      [A, "No problem. Is this an emergency?"], [C, "Yes."],
      [A, "Briefly, what's going on?"], [C, "Server is down."],
      [A, "Please note any emergency services provided will be billed at our after hours rate. Do you accept the emergency after-hours rate?"],
      [C, "Yes."],
      [A, "Thank you. I'm connecting you to our on-call team now. Please stay on the line."],
    ]), "8100");
    expect(d.email).toBeNull();
    expect(d.emergency_requested).toBe(true);
    expect(d.rate_accepted).toBe(true);
    expect(d.transfer_attempted).toBe(true);
  });

  it("change of mind to emergency during the anything-else question", () => {
    const d = basicExtract(call([
      [A, "Is this an emergency?"], [C, "No."],
      [A, "Briefly, what's going on?"], [C, "Bowser is attacking."],
      [A, "Is there anything else you'd like me to note on the ticket?"], [C, "Actually, this is an emergency."],
    ]), "8100");
    expect(d.emergency_requested).toBe(true);
    expect(d.rate_accepted).toBeNull();
  });

  it("rate declined", () => {
    const d = basicExtract(call([
      [A, "Is this an emergency?"], [C, "Yes."],
      [A, "Do you accept the emergency after-hours rate?"], [C, "No, not at that price."],
    ]), "8100");
    expect(d.emergency_requested).toBe(true);
    expect(d.rate_accepted).toBe(false);
  });

  it("caller never spoke → spam/no request", () => {
    expect(basicExtract(call([[A, "May I have your name?"], [A, "Are you still there?"]]), "8100").spam_or_wrong_number).toBe(true);
  });
});

describe("problem text", () => {
  it("drops a leading change-of-mind phrase", () => {
    const d = basicExtract(call([
      [A, "Briefly, what's going on?"], [C, "Actually, it is an emergency. They've taken the hobbits to Isengard"],
    ]), "8100");
    expect(d.problem).toBe("They've taken the hobbits to Isengard");
    expect(d.emergency_requested).toBe(true);
  });
});

describe("basic helpers", () => {
  it("picks the last question in a turn", () => {
    expect(lastQuestion("Thanks, John Snow. What's your company name?")).toBe("company");
    expect(lastQuestion("No problem. Is this an emergency?")).toBe("emergency");
    expect(lastQuestion("Thanks for calling.")).toBeNull();
  });
  it("yes/no by how the answer starts", () => {
    expect(yesNo("Yes, the printer is not working")).toBe(true);
    expect(yesNo("No.")).toBe(false);
    expect(yesNo("How much is it?")).toBeNull();
  });
  it("spoken email", () => {
    expect(spokenEmail("J morrison three one one at gmail dot com")).toBe("jmorrison311@gmail.com");
    expect(spokenEmail("Yes, s smith at smith farmsupply dot com.")).toBe("ssmith@smithfarmsupply.com");
    expect(spokenEmail("John dot snow at yahoo dot com.")).toBe("john.snow@yahoo.com");
    expect(spokenEmail("my email is bob at acme dot com")).toBe("bob@acme.com");
    expect(spokenEmail("mario at yahoo dot com")).toBe("mario@yahoo.com");
    expect(spokenEmail("I'd rather not")).toBeNull();
  });
});

describe("name and company in one answer", () => {
  it("splits 'Dark helmet, druidia' when the company answer is only digits", () => {
    const tx = [
      "[00:00:01] [Conquest After-Hours (8100)]: Thank you for calling. May I have your name? ",
      "[00:00:16] [7708451715 (7708451715)]: Dark helmet, druidia, ",
      "[00:00:19] [Conquest After-Hours (8100)]: Thanks, Dark.  What's your company name? ",
      "[00:00:24] [7708451715 (7708451715)]: 7 7 0 8 4 5 1 7 1 ",
      "[00:00:26] [Conquest After-Hours (8100)]: Thanks, Dridia.  What's the best callback number? ",
      "[00:00:32] [7708451715 (7708451715)]: 5. ",
      "[00:00:35] [Conquest After-Hours (8100)]: 7 7 0 8 4 5 1 7 1 5.  Is that right? ",
      "[00:00:42] [7708451715 (7708451715)]: Yes. ",
    ].join("\n");
    const d = basicExtract(tx, "8100");
    expect(d.caller_name).toBe("Dark helmet");
    expect(d.company).toBe("druidia");
    expect(d.callback_number).toBe("7708451715");
  });
});

describe("rate answered after a question back", () => {
  const t = (lines: [boolean, string][]) =>
    lines.map(([agent, text], i) => `[00:00:${String(10 + i).padStart(2, "0")}] [${agent ? "AI (8100)" : "Caller (7705550100)"}]: ${text}`).join("\n");
  it("goes by the final answer", () => {
    const yes = basicExtract(t([
      [true, "Is this an emergency?"], [false, "Yes."],
      [true, "Briefly, what's going on?"], [false, "Phones are down."],
      [true, "Please note any emergency services provided will be billed at our after-hours rate. Do you accept the emergency after-hours rate?"],
      [false, "How much?"],
      [true, "I don't have the rate details, but our on-call team can go over them with you. Do you accept the emergency after hours rate? Yes or no?"],
      [false, "Yes."],
      [true, "Please hold while I transfer you now."],
    ]), "8100");
    expect(yes.rate_accepted).toBe(true);
    expect(yes.emergency_requested).toBe(true);
    const no = basicExtract(t([
      [true, "Is this an emergency?"], [false, "Yes."],
      [true, "Do you accept the emergency after-hours rate?"], [false, "How much is it?"],
      [true, "Do you accept the emergency after-hours rate, yes or no?"], [false, "No, I'll wait."],
    ]), "8100");
    expect(no.rate_accepted).toBe(false);
  });
});

describe("caller's name", () => {
  const t = (lines: [boolean, string][]) =>
    lines.map(([agent, text], i) => `[00:00:${String(10 + i).padStart(2, "0")}] [${agent ? "AI (8100)" : "Caller (7705550100)"}]: ${text}`).join("\n");
  it("uses the caller's words over a misheard read-back, and their last answer", () => {
    const d = basicExtract(t([
      [true, "May I have your name?"], [false, "I need to talk to Matt."],
      [true, "I can't transfer you to a specific person, but I can take a ticket message for Matt. What's your name?"],
      [false, "Joe Morrison."],
      [true, "Thanks, Jim. What's your company name?"], [false, "Acme."],
    ]), "8100");
    expect(d.caller_name).toBe("Joe Morrison");
  });
  it("still uses the read-back when the answer isn't just a name", () => {
    const d = basicExtract(t([
      [true, "May I have your name?"], [false, "Yeah this is Hank from the front desk"],
      [true, "Thanks, Hank. What's your company name?"], [false, "Acme."],
    ]), "8100");
    expect(d.caller_name).toBe("Hank");
  });
});

describe("spoken email with words and numbers", () => {
  it("joins every word and turns number words into digits", () => {
    expect(spokenEmail("j morrison three eleven at g mail dot com.")).toBe("jmorrison311@gmail.com");
    expect(spokenEmail("Joseph dot morrison at g mail dot com.")).toBe("joseph.morrison@gmail.com");
    expect(spokenEmail("my email is bob at acme dot com")).toBe("bob@acme.com");
    expect(spokenEmail("It's s smith at smith farm supply dot com")).toBe("ssmith@smithfarmsupply.com");
  });
});

describe("company said with the name", () => {
  it("drops a trailing yes", () => {
    const t = [
      "[00:00:01] [AI (8100)]: May I have your name?",
      "[00:00:05] [Caller (7705550100)]: Tom Rollinson, Comcast Solutions. Yes.",
      "[00:00:08] [AI (8100)]: Thanks, Tom. What's your company name?",
      "[00:00:10] [Caller (7705550100)]: 1-800-432-1000.",
    ].join("\n");
    const d = basicExtract(t, "8100");
    expect(d.caller_name).toBe("Tom Rollinson");
    expect(d.company).toBe("Comcast Solutions");
  });
});
