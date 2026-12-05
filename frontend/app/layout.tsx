import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "VigilPay | Real-time fraud risk scoring",
  description: "Score every payment in milliseconds with an explainable rules engine.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased dark">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
