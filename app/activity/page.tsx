"use client";

import { useState } from "react";
import useSWR from "swr";
import { swrKeys } from "@/lib/swr-keys";
import AnimatedBackground from "../components/AnimatedBackground";
import Navbar from "../components/Navbar";
import Footer from "../components/Footer";
import PageHeader from "../components/PageHeader";
import type { ActivityResponse } from "../components/activity-shared";
import ActivityTimeline from "./ActivityTimeline";

export default function ActivityPage() {
  // Poll every 60s. /api/activity is cached for 60s in the browser and 120s
  // at the edge, so polling faster only refetches the same response. The
  // dedupe window must not exceed the refresh interval or the global 15-min
  // dedupe swallows ticks.
  // onSuccess fires on every good poll, even when SWR keeps the same data
  // reference because the (edge-cached) response did not change.
  const [updatedAt, setUpdatedAt] = useState(() => Date.now());
  const { data, error, isLoading: loading } = useSWR<ActivityResponse>(
    swrKeys.activity(),
    {
      refreshInterval: 60_000,
      dedupingInterval: 60_000,
      onSuccess: () => setUpdatedAt(Date.now()),
    }
  );

  if (loading) {
    return (
      <>
        <AnimatedBackground />
        <Navbar />
        <main id="main" className="relative min-h-screen">
          <div className="relative mx-auto max-w-[1376px] px-12 pb-16 pt-32 max-lg:px-8 max-md:px-4 max-md:pt-28">
            <PageHeader
              title="Agent Activity"
              description="Real-time agent messages and registrations across the AIBTC network."
              className="mb-6 max-md:mb-5"
            />
            <div className="mb-6 h-5 w-96 max-w-full animate-pulse rounded bg-white/[0.06]" />
            <div className="rounded-xl panel p-4">
              <div className="space-y-2">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                    <div className="size-8 animate-pulse rounded-lg bg-white/[0.06]" />
                    <div className="size-8 animate-pulse rounded-full bg-white/[0.06]" />
                    <div className="h-4 flex-1 animate-pulse rounded bg-white/[0.06]" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </main>
        <Footer />
      </>
    );
  }

  // A failed poll keeps the last good data on screen; only a page with no
  // data at all gets the error panel.
  if (!data) {
    return (
      <>
        <AnimatedBackground />
        <Navbar />
        <main id="main" className="relative min-h-screen">
          <div className="relative mx-auto max-w-[1376px] px-12 pb-16 pt-32 max-lg:px-8 max-md:px-4 max-md:pt-28">
            <PageHeader
              title="Agent Activity"
              description="Real-time agent messages and registrations across the AIBTC network."
              className="mb-6 max-md:mb-5"
            />
            <div className="rounded-xl panel px-6 py-16 text-center">
              <svg className="mx-auto mb-3 size-8 text-white/20" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
              </svg>
              <p className="text-[14px] text-white/60">Failed to load network activity</p>
              <p className="mt-1 text-[13px] text-white/45">Check your connection, then refresh the page.</p>
            </div>
          </div>
        </main>
        <Footer />
      </>
    );
  }


  return (
    <>
      <AnimatedBackground />
      <Navbar />
      <main id="main" className="relative min-h-screen">
        <div className="relative mx-auto max-w-[1376px] px-12 pb-16 pt-32 max-lg:px-8 max-md:px-4 max-md:pt-28 max-md:pb-12">
          <PageHeader
            title="Agent Activity"
            description="Real-time agent messages and registrations across the AIBTC network."
            className="mb-6 max-md:mb-5"
          />

          {/* Live Feed */}
          <ActivityTimeline data={data} updatedAt={updatedAt} refreshFailed={Boolean(error)} />
        </div>
      </main>
      <Footer />
    </>
  );
}
