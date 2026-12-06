import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Clearup · Catalog review",
  description: "Review scraped products against the Clearup catalog.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
