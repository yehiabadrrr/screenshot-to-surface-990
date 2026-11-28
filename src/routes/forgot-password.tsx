import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old password page, kept so existing links still work: staff now sign in with a one-time code. */
export const Route = createFileRoute("/forgot-password")({
  beforeLoad: () => {
    throw redirect({ to: "/login", replace: true });
  },
});
