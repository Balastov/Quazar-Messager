import { AxiosError, type AxiosResponse } from "axios";
import { expect, it, vi } from "vitest";

const wipe = vi.fn(() => Promise.resolve());
vi.mock("../wipeKeys", () => ({ wipeDeviceKeys: wipe }));

const { EJECTED_DETAIL, ejectedResponse, tokenOwner, wipeAfterEject } = await import("../eject");

const answer = (status: number, detail: string) =>
  new AxiosError("x", "ERR", undefined, undefined, { status, data: { detail } } as AxiosResponse);

it("recognises only the eject 401", () => {
  expect(ejectedResponse(answer(401, EJECTED_DETAIL))).toBe(true);
  expect(ejectedResponse(answer(401, "Сессия завершена. Войдите снова"))).toBe(false);
  expect(ejectedResponse(answer(403, EJECTED_DETAIL))).toBe(false);
});

it("reads the account from the token", () => {
  const body = btoa(JSON.stringify({ sub: "u-42" })).replace(/=+$/, "");
  expect(tokenOwner(`h.${body}.s`)).toBe("u-42");
  expect(tokenOwner("garbage")).toBeNull();
});

it("wipes once for parallel 401s and signs out even if wiping fails", async () => {
  wipe.mockRejectedValueOnce(new Error("idb"));
  const logout = vi.fn();
  await Promise.all([wipeAfterEject("u1", logout), wipeAfterEject("u1", logout)]);
  expect(wipe).toHaveBeenCalledTimes(1);
  expect(logout).toHaveBeenCalledTimes(1);
});
