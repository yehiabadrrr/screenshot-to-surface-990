import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({
  recordPayment: vi.fn(),
  markAttendance: vi.fn(),
  approveSession: vi.fn(),
  correctEntry: vi.fn(),
  sellPackage: vi.fn(),
  amendAttendance: vi.fn(),
}));
vi.mock("@/lib/api/money", () => api);

import { SaveQueueProvider, useSaveQueue, type JobInput } from "./save-queue";

const CENTER = "11111111-1111-4111-8111-111111111111";
const payment: JobInput = {
  kind: "payment",
  studentCode: "S-1",
  studentUuid: "22222222-2222-4222-8222-222222222222",
  amount: 50000,
  method: "Cash",
  branch: "Main",
};
const wrap = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    <SaveQueueProvider centerId={CENTER} userId="u1" by="Reem">
      {children}
    </SaveQueueProvider>
  </QueryClientProvider>
);

beforeEach(() => {
  localStorage.clear();
  for (const f of Object.values(api)) f.mockReset();
});
afterEach(() => localStorage.clear());

describe("save queue", { timeout: 15_000 }, () => {
  it("shows a write at once and drops it once saved", async () => {
    let finish: (v: unknown) => void = () => {};
    api.recordPayment.mockReturnValue(new Promise((r) => (finish = r)));
    const { result } = renderHook(() => useSaveQueue(), { wrapper: wrap });
    act(() => void result.current.enqueue(payment, "33333333-3333-4333-8333-333333333333"));
    expect(result.current.jobs).toHaveLength(1);
    expect(result.current.jobs[0]!.state).toBe("saving");
    expect(api.recordPayment).toHaveBeenCalledWith({
      data: expect.objectContaining({
        key: "33333333-3333-4333-8333-333333333333",
        centerId: CENTER,
        amountPiastres: 50000,
        method: "cash",
      }),
    });
    await act(async () => finish({ id: "x", entry_code: "TX-1" }));
    await waitFor(() => expect(result.current.jobs).toHaveLength(0));
  });

  it("keeps a failed write as not saved yet, and retries it with the same key", async () => {
    api.recordPayment.mockRejectedValue(new Error("Could not save the payment."));
    const { result } = renderHook(() => useSaveQueue(), { wrapper: wrap });
    act(() => void result.current.enqueue(payment));
    await waitFor(() => expect(result.current.jobs[0]?.state).toBe("failed"), { timeout: 6000 });
    expect(result.current.jobs[0]!.error).toBe("Could not save the payment.");
    // Kept in this browser, so a reload does not lose it.
    expect(JSON.parse(localStorage.getItem(`markazly-unsaved:${CENTER}:u1`)!)).toHaveLength(1);

    api.recordPayment.mockResolvedValueOnce({ id: "x", entry_code: "TX-1" });
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.jobs).toHaveLength(0));
    const [first, second] = api.recordPayment.mock.calls.map((c) => c[0].data.key);
    expect(second).toBe(first);
    expect(localStorage.getItem(`markazly-unsaved:${CENTER}:u1`)).toBeNull();
  });

  it("a lost connection reads as a connection problem, not a browser error", async () => {
    api.recordPayment.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useSaveQueue(), { wrapper: wrap });
    act(() => void result.current.enqueue(payment));
    await waitFor(() => expect(result.current.jobs[0]?.state).toBe("failed"), { timeout: 6000 });
    expect(result.current.jobs[0]!.error).toBe("Could not save. Check the connection.");
  });

  it("tries a failed sign-in check again by itself, with the same key", async () => {
    api.recordPayment
      .mockRejectedValueOnce(new Error("Your session has expired. Sign in again."))
      .mockResolvedValue({ id: "x", entry_code: "TX-1" });
    const { result } = renderHook(() => useSaveQueue(), { wrapper: wrap });
    act(() => void result.current.enqueue(payment));
    await waitFor(() => expect(result.current.jobs).toHaveLength(0), { timeout: 3000 });
    const keys = api.recordPayment.mock.calls.map((c) => c[0].data.key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("does not retry a refusal", async () => {
    api.recordPayment.mockRejectedValue(new Error("You don't have permission to do that."));
    const { result } = renderHook(() => useSaveQueue(), { wrapper: wrap });
    act(() => void result.current.enqueue(payment));
    await waitFor(() => expect(result.current.jobs[0]?.state).toBe("failed"), { timeout: 6000 });
    expect(api.recordPayment).toHaveBeenCalledTimes(1);
  });

  it("enqueuing the same form submission twice records one write", async () => {
    api.recordPayment.mockResolvedValue({ id: "x", entry_code: "TX-1" });
    const { result } = renderHook(() => useSaveQueue(), { wrapper: wrap });
    act(() => {
      result.current.enqueue(payment, "44444444-4444-4444-8444-444444444444");
      result.current.enqueue(payment, "44444444-4444-4444-8444-444444444444");
    });
    await waitFor(() => expect(result.current.jobs).toHaveLength(0));
    expect(api.recordPayment).toHaveBeenCalledTimes(1);
  });

  it("sends unsaved work from an earlier visit again, with its keys", async () => {
    localStorage.setItem(
      `markazly-unsaved:${CENTER}:u1`,
      JSON.stringify([
        {
          key: "55555555-5555-4555-8555-555555555555",
          input: payment,
          state: "failed",
          by: "Reem",
          at: "",
        },
      ]),
    );
    api.recordPayment.mockResolvedValue({ id: "x", entry_code: "TX-1" });
    const { result } = renderHook(() => useSaveQueue(), { wrapper: wrap });
    await waitFor(() => expect(result.current.jobs).toHaveLength(0));
    expect(api.recordPayment.mock.calls[0]![0].data.key).toBe(
      "55555555-5555-4555-8555-555555555555",
    );
  });

  it("a newer mark for the same student replaces an unsaved older one", async () => {
    api.markAttendance
      .mockRejectedValueOnce(new Error("You don't have permission to do that."))
      .mockResolvedValue("session");
    const marks = (m: Record<string, "Present" | "Absent">): JobInput => ({
      kind: "marks",
      classCode: "C-1",
      classUuid: "66666666-6666-4666-8666-666666666666",
      date: "2026-11-29",
      marks: m,
      studentUuids: {
        "S-1": "77777777-7777-4777-8777-777777777777",
        "S-2": "88888888-8888-4888-8888-888888888888",
      },
    });
    const { result } = renderHook(() => useSaveQueue(), { wrapper: wrap });
    act(() => void result.current.enqueue(marks({ "S-1": "Present", "S-2": "Present" })));
    await waitFor(() => expect(result.current.jobs[0]?.state).toBe("failed"), { timeout: 6000 });
    act(() => void result.current.enqueue(marks({ "S-1": "Absent" })));
    await waitFor(() =>
      expect(result.current.jobs.filter((j) => j.state === "saving")).toHaveLength(0),
    );
    // The failed job now only holds S-2; S-1's newer mark was sent on its own.
    const left = result.current.jobs.find((j) => j.state === "failed");
    expect(left?.input.kind === "marks" && left.input.marks).toEqual({ "S-2": "Present" });
    expect(api.markAttendance.mock.calls[1]![0].data.marks).toEqual({
      "77777777-7777-4777-8777-777777777777": "absent",
    });
  });
});
