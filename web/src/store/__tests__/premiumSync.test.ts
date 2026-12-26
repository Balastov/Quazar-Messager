import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { User } from "../../api/types";

const h = vi.hoisted(() => ({
  status: [] as ((open: boolean) => void)[],
  listeners: [] as ((s: { user: unknown }) => void)[],
  user: null as unknown,
  me: vi.fn(),
  loadPinned: vi.fn(async () => {}),
  refreshLimits: vi.fn(async () => {}),
  refreshStar: vi.fn(async () => {}),
}));
vi.mock("../../ws/socket", () => ({ socket: { onStatus: (fn: (open: boolean) => void) => { h.status.push(fn); return () => { h.status = []; }; } } }));
vi.mock("../../api/users", () => ({ usersApi: { me: h.me } }));
vi.mock("../../api/premium", () => ({ premiumApi: {} }));
vi.mock("../auth", () => ({
  useAuthStore: {
    getState: () => ({ user: h.user, setUser }),
    subscribe: (fn: (s: { user: unknown }) => void) => { h.listeners.push(fn); return () => { h.listeners = []; }; },
  },
}));
vi.mock("../pinned", () => ({ usePinnedStore: { getState: () => ({ pinned: { limit: 5 }, load: h.loadPinned }) } }));
vi.mock("../stars", () => ({
  useStarsStore: { getState: () => ({ loaded: true, details: { mine: { id: "mine", owner_id: "me" }, other: { id: "other", owner_id: "bob" } }, refreshLimits: h.refreshLimits, refreshStar: h.refreshStar }) },
}));
const { startPremiumSync } = await import("../premiumSync");

function setUser(user: unknown) { h.user = user; h.listeners.forEach((fn) => fn({ user })); }
const user = (kind: string | null, id = "me") => ({ id, premium: { active: !!kind, kind, forever: false, until: kind && "2027-01-26T00:00:00Z" } }) as unknown as User;
let stop: () => void;
beforeEach(() => { vi.clearAllMocks(); h.user = user(null); stop = startPremiumSync(); });
afterEach(() => stop());

it("refreshes everything that depends on Premium as soon as it is granted", () => {
  setUser({ ...user(null), username: "новое имя" });
  expect(h.refreshLimits).not.toHaveBeenCalled();
  setUser(user("gift"));
  expect(h.refreshLimits).toHaveBeenCalledOnce();
  expect(h.loadPinned).toHaveBeenCalledOnce();
  expect(h.refreshStar.mock.calls).toEqual([["mine"]]);
  // Другой аккаунт загрузит своё сам.
  setUser(user(null, "bob"));
  expect(h.refreshLimits).toHaveBeenCalledOnce();
});

it("learns about Premium granted while the connection was down", async () => {
  h.me.mockResolvedValue(user("gift"));
  h.status.forEach((fn) => fn(true));
  expect(h.me).not.toHaveBeenCalled();
  h.status.forEach((fn) => fn(false));
  h.status.forEach((fn) => fn(true));
  await vi.waitFor(() => expect(h.refreshLimits).toHaveBeenCalledOnce());
});
