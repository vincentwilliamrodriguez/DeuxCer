import { describe, expect, it } from "vitest";
import {
  decodeHtmlEntities,
  extractBulletsFromNote,
  extractPlainText,
} from "../../server/src/ingestion/htmlBullets.js";
import { PRE_SEEDED_BULLET_HEADERS } from "../../shared/constants.js";

const rules = PRE_SEEDED_BULLET_HEADERS.map((h) => ({
  headerText: h.headerText,
  bulletType: h.bulletType,
}));

describe("htmlBullets", () => {
  it("decodes named, decimal, and hex HTML entities", () => {
    expect(decodeHtmlEntities("A&nbsp;&amp;&nbsp;B &mdash; &#39;hi&#x2019; &quot;ok&quot;")).toBe(
      "A & B \u2014 'hi\u2019 \"ok\"",
    );
  });

  it("extracts ordered typed bullets from nested div/ol/ul containers and skips empty placeholders", () => {
    const html = [
      "<div><b>Accomplishments for today:</b></div>",
      "<div><ol><li>Shipped API tests.</li><li><br></li><li>Fixed query plan.</li></ol></div>",
      "<div><b>Significant events today:</b><ul><li>Morning run &amp; coffee.</li></ul></div>",
      "<div><b>Grateful for:</b><ol><li>Good sleep.</li></ol></div>",
      "<div><b>Worries:</b><ol><li>   </li><li>Deadline next week.</li></ol></div>",
      "<div><b>Probing thoughts/ideas:</b><ul><li>Keep notes concise.</li></ul></div>",
      "<div><b>Plans for tomorrow:</b><ol><li>Review roadmap.</li></ol></div>",
      "<div><b>Thoughts:</b><ul><li>Legacy thought bullet.</li></ul></div>",
    ].join("");

    const bullets = extractBulletsFromNote(html, true, rules);
    expect(bullets.map((b) => [b.bulletType, b.text])).toEqual([
      ["accomplishment", "Shipped API tests."],
      ["accomplishment", "Fixed query plan."],
      ["event", "Morning run & coffee."],
      ["gratitude", "Good sleep."],
      ["worry", "Deadline next week."],
      ["main", "Keep notes concise."],
      ["plan_old", "Review roadmap."],
      ["main", "Legacy thought bullet."],
    ]);
    expect(bullets.map((b) => b.bulletIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("emits a single main or extra bullet for plain-text / listless notes", () => {
    const mainBullets = extractBulletsFromNote("Plain journal reflection.", true, rules);
    expect(mainBullets).toHaveLength(1);
    expect(mainBullets[0].bulletType).toBe("main");
    expect(mainBullets[0].text).toBe("Plain journal reflection.");

    const extraBullets = extractBulletsFromNote("<div>45% meaningful</div>", false, rules);
    expect(extraBullets).toHaveLength(1);
    expect(extraBullets[0].bulletType).toBe("extra");
    expect(extraBullets[0].text).toBe("45% meaningful");
  });

  it("extracts sanitized plain text preserving line breaks", () => {
    const text = extractPlainText("<div>Hello&nbsp;<b>world</b><br>Second&nbsp;line</div>");
    expect(text).toBe("Hello world\nSecond line");
  });

  it("reports unrecognized colon-terminated bold headers via onUnmappedHeader while ignoring inline bold prose", () => {
    const unmapped: string[] = [];
    const html = [
      "<div><b>Unexpected section:</b><ul><li>Item one.</li></ul></div>",
      "<div><b>Important emphasis</b> without colon.</div>",
    ].join("");
    extractBulletsFromNote(html, true, rules, {
      onUnmappedHeader: (hdr) => unmapped.push(hdr),
    });
    expect(unmapped).toEqual(["Unexpected section:"]);
  });
});
