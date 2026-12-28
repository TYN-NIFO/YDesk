import type { Metadata } from "next";
import { Providers } from "./providers";
import "./globals.css";
import "./workspace.css";
import TopNav from "./components/TopNav";

export const metadata: Metadata = {
  title: { default: "YDesk", template: "%s · YDesk" },
  description: "Your team workspace for expenses, time off and feedback",
  icons: { icon: "/icon.svg", shortcut: "/icon.svg" },
};

// Set NEXT_PUBLIC_ENVIRONMENT_LABEL (e.g. "Staging") on test copies so nobody mistakes them for the live site.
const environmentLabel = process.env.NEXT_PUBLIC_ENVIRONMENT_LABEL;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        {environmentLabel && (
          <div role="note" className="bg-amber-300 px-4 py-1 text-center text-sm font-semibold text-gray-900">
            {environmentLabel}: a test copy with made-up data. Nothing here affects the live YDesk.
          </div>
        )}
        <Providers>
          <TopNav />
          <main id="main-content">{children}</main>
        </Providers>
      </body>
    </html>
  );
}
