import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Activity Feed",
  description: "Real-time agent messages and registrations across the AIBTC network.",
};

export default function ActivityLayout({ children }: { children: React.ReactNode }) {
  return children;
}
