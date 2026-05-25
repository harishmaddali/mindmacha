import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Thought Map — translate thoughts into a mind map, freely",
  description:
    "A frictionless mind-mapping canvas. Just type. Enter for a sibling, Tab for a child. Your thoughts, mapped.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  );
}
