import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Ticks from "../Ticks";

const draw = (status: string) => renderToStaticMarkup(createElement(Ticks, { status }));
const count = (html: string) => html.split("<path").length - 1;

describe("галочки своих сообщений", () => {
  it("по контуру: одна — отправлено, две — доставлено", () => {
    expect(count(draw("sent"))).toBe(1);
    expect(count(draw("delivered"))).toBe(2);
    expect(draw("sent")).toContain('fill="none"');
    expect(draw("delivered")).toContain('fill="none"');
  });

  it("залитые: две — прочитано", () => {
    expect(count(draw("read"))).toBe(2);
    expect(draw("read")).toContain('fill="currentColor"');
  });
});
