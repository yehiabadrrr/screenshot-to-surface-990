/** Approve and Record payout wait while a pay write of the teacher is saving (usePayHold). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ approveStatement: vi.fn() }));
vi.mock("@/lib/api/money", () => api);

import { usePayHold } from "./hooks";
import { SaveQueueProvider, useSaveQueue, type JobInput } from "./save-queue";

const CENTER = "11111111-1111-4111-8111-111111111111";
const TEACHER = "22222222-2222-4222-8222-222222222222";
const approval: JobInput = {
  kind: "approveStatement",
  teacherUuid: TEACHER,
  teacherName: "Teacher",
  month: "2026-11-01",
  expectedDue: 100000,
};

const setup = (statement: () => Promise<string>) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const seen: { data: string | undefined; held: boolean; other: boolean; jobs: number }[] = [];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <SaveQueueProvider centerId={CENTER} userId="u1" by="Reem">
        {children}
      </SaveQueueProvider>
    </QueryClientProvider>
  );
  const view = renderHook(
    () => {
      const q = useQuery({ queryKey: ["money", CENTER, "statement"], queryFn: statement });
      const queue = useSaveQueue();
      const held = usePayHold(TEACHER, q.isFetching);
      const other = usePayHold("33333333-3333-4333-8333-333333333333", false);
      seen.push({ data: q.data, held, other, jobs: queue.jobs.length });
      return { q, queue, held };
    },
    { wrapper },
  );
  return { ...view, seen };
};

beforeEach(() => {
  localStorage.clear();
  api.approveStatement.mockReset();
});
afterEach(() => localStorage.clear());

describe("usePayHold", { timeout: 15_000 }, () => {
  it("holds from the tap until the new figures are on screen, for that teacher only", async () => {
    let save: (v: unknown) => void = () => {};
    let read: (v: string) => void = () => {};
    const statement = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("open")
      .mockReturnValueOnce(new Promise((r) => (read = r)));
    api.approveStatement.mockReturnValue(new Promise((r) => (save = r)));
    const { result, seen } = setup(statement);
    await waitFor(() => expect(result.current.q.data).toBe("open"));
    await waitFor(() => expect(result.current.held).toBe(false));

    seen.length = 0;
    act(() => void result.current.queue.enqueue(approval));
    expect(result.current.held).toBe(true);

    // Saved: the job is gone, the statement is being read again and still shows the old figures.
    await act(async () => save({}));
    await waitFor(() => expect(statement).toHaveBeenCalledTimes(2));
    expect(result.current.queue.jobs).toHaveLength(0);
    expect(result.current.q.data).toBe("open");
    expect(result.current.held).toBe(true);

    await act(async () => read("approved"));
    await waitFor(() => expect(result.current.held).toBe(false));
    expect(result.current.q.data).toBe("approved");
    // At no render in between were the old figures shown with the buttons active.
    expect(seen.filter((x) => x.data === "open" && !x.held)).toEqual([]);
    expect(seen.some((x) => x.other)).toBe(false);
  });

  it("a refused write does not hold: it can be reviewed and sent again", async () => {
    api.approveStatement.mockRejectedValue(
      new Error("The statement changed since it was opened. Review it again."),
    );
    const { result } = setup(() => Promise.resolve("open"));
    await waitFor(() => expect(result.current.held).toBe(false));
    act(() => void result.current.queue.enqueue(approval));
    expect(result.current.held).toBe(true);
    await waitFor(() => expect(result.current.queue.jobs[0]?.state).toBe("failed"), {
      timeout: 6000,
    });
    expect(result.current.held).toBe(false);
  });
});
