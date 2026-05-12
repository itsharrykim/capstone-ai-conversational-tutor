import "./globals.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Conversational AI English Tutor",
  description:
    "A Next.js English-learning tutor with proficiency placement, guided vocabulary lessons, and voice conversation powered by the OpenAI API",
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
