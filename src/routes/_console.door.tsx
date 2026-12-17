import { createFileRoute } from "@tanstack/react-router";
import { DoorScreen } from "@/components/door/door-screen";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_console/door")({
  head: pageHead("Door", "Check students in and collect as they arrive, online or offline."),
  component: DoorScreen,
});
