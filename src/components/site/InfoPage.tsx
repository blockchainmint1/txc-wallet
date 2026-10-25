import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

/** Shared shell for the wallet's plain-English info pages (terms, privacy, manifesto). */
export function InfoPage({
  title,
  updated,
  children,
}: {
  title: string;
  updated: string;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-2">
            <img
              src="/favicon.png"
              alt=""
              width={32}
              height={32}
              className="h-8 w-8 rounded-md"
            />
            <span className="text-base font-semibold leading-tight">TEXITcoin Wallet</span>
          </div>
          <Link to="/" className="text-sm text-muted-foreground hover:text-foreground">
            Back to wallet
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-xs text-muted-foreground">Last updated: {updated}</p>
        <div className="mt-6 space-y-5 text-sm leading-relaxed text-foreground [&_a]:underline [&_h2]:mt-6 [&_h2]:text-base [&_h2]:font-semibold [&_li]:marker:text-muted-foreground [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5">
          {children}
        </div>
      </main>

      <footer className="mx-auto max-w-3xl px-4 py-6 text-xs text-muted-foreground">
        Part of the{" "}
        <a href="https://honest.money" className="underline hover:text-foreground">
          honest.money
        </a>{" "}
        ecosystem ·{" "}
        <Link to="/terms" className="underline hover:text-foreground">
          Terms
        </Link>{" "}
        ·{" "}
        <Link to="/privacy" className="underline hover:text-foreground">
          Privacy
        </Link>{" "}
        ·{" "}
        <Link to="/manifesto" className="underline hover:text-foreground">
          Manifesto
        </Link>
      </footer>
    </div>
  );
}
