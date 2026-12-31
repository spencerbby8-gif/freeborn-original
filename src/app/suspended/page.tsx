import type { Metadata } from "next";
import { SuspendedExperience } from "./suspended-experience";

export const metadata: Metadata = { title: "Account restricted", robots: { index: false } };

export default function SuspendedPage() {
  return <SuspendedExperience />;
}
