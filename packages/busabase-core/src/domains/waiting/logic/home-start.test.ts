import { beforeEach, describe, expect, it, vi } from "vitest";
import { waitingListFixture } from "../utils/waiting-fixture";
import { loadHomeStart } from "./home-start";

const page = { items: [], total: 0, page: 1, pageSize: 50 };
const read = vi.hoisted(() => ({
  listPersonalTasks: vi.fn(),
  listTasks: vi.fn(),
  listWaiting: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("./waiting", () => ({ listWaiting: read.listWaiting }));
vi.mock("../../tasks/logic/tasks", () => ({ listTasks: read.listTasks }));
vi.mock("../../personal-tasks/logic/personal-tasks", () => ({
  listPersonalTasks: read.listPersonalTasks,
}));

const db = {} as Parameters<typeof loadHomeStart>[0];
const waiting = waitingListFixture();

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  read.listWaiting.mockResolvedValue(waiting);
  read.listTasks.mockResolvedValue(page);
  read.listPersonalTasks.mockResolvedValue(page);
});

describe("the lists Home opens with", () => {
  it("are read once each, with the next seven days", async () => {
    vi.clearAllMocks();
    const start = await loadHomeStart(db);
    expect(start).toMatchObject({ waiting, unassigned: page, days: { space: page } });
    expect(read.listWaiting).toHaveBeenCalledTimes(1);
    expect(read.listTasks).toHaveBeenCalledTimes(2);
    expect(read.listPersonalTasks).toHaveBeenCalledTimes(1);
  });

  it("keep what waits when the days could not be read", async () => {
    read.listPersonalTasks.mockRejectedValue(new Error("statement timeout"));
    expect(await loadHomeStart(db)).toEqual({ waiting, unassigned: page, days: null });
  });

  it("leave the page to ask by itself when what waits could not be read", async () => {
    read.listWaiting.mockRejectedValue(new Error("statement timeout"));
    expect(await loadHomeStart(db)).toBeNull();
  });
});
