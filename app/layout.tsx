import { GLASS_BOOT } from "@/lib/glass-preferences";
import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import { AppShell } from "@/components/app-shell";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000"),
  title: {
    default: "Dokter Repo — Your AI Repository Engineer",
    template: "%s | Dokter Repo",
  },
  description: "A GitHub-native AI repository engineer with bring-your-own-key provider support.",
  applicationName: "Dokter Repo",
  openGraph: {
    title: "Dokter Repo — Your AI Repository Engineer",
    description: "Understand your repository. Work with your AI. Stay in control.",
    siteName: "Dokter Repo",
    type: "website",
    images: [{ url: "/opengraph-image.png", width: 1200, height: 630, type: "image/png", alt: "Dokter Repo: your AI repository engineer. A glass lens inspects a code change that is waiting for approval." }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Dokter Repo — Your AI Repository Engineer",
    description: "An AI engineer for GitHub repositories with bring-your-own-key provider support.",
    images: [{ url: "/opengraph-image.png", alt: "Dokter Repo: your AI repository engineer. A glass lens inspects a code change that is waiting for approval." }],
  },
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#0c0d10",
  colorScheme: "dark",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <head><script dangerouslySetInnerHTML={{ __html: GLASS_BOOT }} /></head>
      <body><AppShell>{children}</AppShell></body>
    </html>
  );
}
