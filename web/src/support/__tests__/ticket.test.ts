import { describe, expect, it } from "vitest";
import { STATUS_LABEL, TICKET_PREFIX, isClosed, parseTicket } from "../ticket";

const card = (status: string) =>
  TICKET_PREFIX + JSON.stringify({ id: "t1", number: 7, kind: "bug", text: "x", images: [], status });

describe("обращения", () => {
  it("понимают статусы «Отклонено» и «Потеряло актуальность»", () => {
    expect(parseTicket(card("rejected"))?.status).toBe("rejected");
    expect(parseTicket(card("obsolete"))?.status).toBe("obsolete");
    expect(STATUS_LABEL.rejected).toBe("Отклонено");
    expect(STATUS_LABEL.obsolete).toBe("Потеряло актуальность");
    expect(parseTicket(card("unknown"))).toBeNull();
  });

  it("закрытые обращения не исправляются", () => {
    expect(isClosed("done")).toBe(true);
    expect(isClosed("rejected")).toBe(true);
    expect(isClosed("obsolete")).toBe(true);
    expect(isClosed("queued")).toBe(false);
    expect(isClosed("in_progress")).toBe(false);
  });
});
