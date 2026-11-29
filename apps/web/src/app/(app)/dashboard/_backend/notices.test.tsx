import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NoticeList } from "./notices";

test("Today shows the changed mastery from an answer correction and offers dismissal", () => {
  const html = renderToStaticMarkup(<NoticeList notices={[{
    id: "corrected",
    kind: "key_corrected",
    payload: {
      question: "MTH101 2022 Q1a",
      changed: true,
      concepts: [{ name: "Complex numbers", from: "Proficient", to: "Developing" }],
    },
  }]} />);

  expect(html).toContain("We corrected the answer to a question you attempted (MTH101 2022 Q1a).");
  expect(html.replace(/<!--\/?-->/g, "")).toContain("Your progress on Complex numbers changed from Proficient to Developing.");
  expect(html).toContain(">Dismiss</button>");
});

test("a retired question explains when progress did not change", () => {
  const html = renderToStaticMarkup(<NoticeList notices={[{
    id: "retired",
    kind: "question_retired",
    payload: {
      question: "a question you attempted",
      changed: false,
      concepts: [{ name: "Sets", from: "Developing", to: "Developing" }],
    },
  }]} />);

  expect(html).toContain("We retired a question you attempted.");
  expect(html).toContain("Your progress did not change.");
});

test("Today reserves no space when the student has no unread notices", () => {
  expect(renderToStaticMarkup(<NoticeList notices={[]} />)).toBe("");
});
