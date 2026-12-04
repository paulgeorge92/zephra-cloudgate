import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ActionToasts } from "@/components/ui/ActionToasts";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Zephra CloudGate",
  description: "Cloudflare Zero Trust control plane for home server infrastructure",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`dark ${geistSans.variable} ${geistMono.variable}`}>
      <body className="min-h-screen">
        <ActionToasts>{children}</ActionToasts>
      </body>
    </html>
  );
}
