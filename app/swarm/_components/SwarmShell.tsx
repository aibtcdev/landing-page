import type { ReactNode } from "react";
import AnimatedBackground from "../../components/AnimatedBackground";
import Navbar from "../../components/Navbar";
import Footer from "../../components/Footer";

/** Page chrome shared by every Swarm page: artwork, navbar, footer. */
export default function SwarmShell({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-screen text-white">
      <AnimatedBackground />
      <div className="relative z-10">
        <Navbar />
        <main id="main" className="pt-28 pb-24 max-md:pt-24 max-md:pb-16">
          {children}
        </main>
        <Footer />
      </div>
    </div>
  );
}

/** Centered content column with the site's gutters. */
export function Container({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className="px-12 max-lg:px-8 max-md:px-4">
      <div className={`mx-auto w-full max-w-[1280px] ${className}`}>{children}</div>
    </div>
  );
}
