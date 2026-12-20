import {beforeEach, expect, it, vi} from "vitest";

const handlers: ((event: any) => void)[] = [];
vi.mock("../../ws/socket", () => ({socket: {on: (fn: (event: any) => void) => {handlers.push(fn); return () => {};}, onStatus: () => () => {}}}));
const api = vi.hoisted(() => ({blockDetails: vi.fn(), block: vi.fn(), unblock: vi.fn(), report: vi.fn()}));
vi.mock("../../api/users", () => ({usersApi: api}));
const {FULL_BLOCK, NO_BLOCK, isBlockedIn, useBlocksStore} = await import("../blocks");

const emit = (event: object) => handlers.forEach((fn) => fn(event));

beforeEach(() => {
  vi.clearAllMocks();
  useBlocksStore.setState({ids: [], byUser: {}, loaded: false});
});

it("loads blocks by parts", async () => {
  api.blockDetails.mockResolvedValue([
    {user: {id: "bob"}, full: false, calls: false, dm: false, satellites: true, rooms: false},
    {user: {id: "eve"}, full: true, calls: false, dm: false, satellites: false, rooms: false},
  ]);
  await useBlocksStore.getState().load();
  expect(useBlocksStore.getState().ids.sort()).toEqual(["bob", "eve"]);
  expect(isBlockedIn("bob", "satellites")).toBe(true);
  expect(isBlockedIn("bob", "dm")).toBe(false);
  // Полная — значит всё, что бы ни пришло в частях.
  expect(useBlocksStore.getState().byUser.eve).toEqual(FULL_BLOCK);
});

it("full sends every part, nothing selected unblocks", async () => {
  await useBlocksStore.getState().setBlock("bob", {...NO_BLOCK, full: true});
  expect(api.block).toHaveBeenCalledWith("bob", FULL_BLOCK);
  expect(isBlockedIn("bob", "rooms")).toBe(true);

  await useBlocksStore.getState().setBlock("bob", NO_BLOCK);
  expect(api.unblock).toHaveBeenCalledWith("bob");
  expect(isBlockedIn("bob")).toBe(false);
  expect(useBlocksStore.getState().ids).toEqual([]);
});

it("follows other devices, old events mean messages and calls", () => {
  emit({type: "blocks_changed", user_id: "bob", blocked: true, full: false, calls: true, dm: false, satellites: false, rooms: true});
  expect(useBlocksStore.getState().byUser.bob).toEqual({full: false, calls: true, dm: false, satellites: false, rooms: true});
  emit({type: "blocks_changed", user_id: "eve", blocked: true});
  expect(useBlocksStore.getState().byUser.eve).toEqual({...NO_BLOCK, calls: true, dm: true});
  emit({type: "blocks_changed", user_id: "bob", blocked: false, full: false, calls: false, dm: false, satellites: false, rooms: false});
  expect(useBlocksStore.getState().ids).toEqual(["eve"]);
});
