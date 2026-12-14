import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  variable: "--font-plus-jakarta",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://smartcall.in"),
  title: "Smartcall — AI Voice Calling Agent for Businesses",
  description:
    "Smartcall helps businesses automatically call leads, have natural Hindi/Hinglish/English conversations, qualify leads, summarize calls and schedule follow-ups.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
   <html
  lang="en"
  data-scroll-behavior="smooth"
  className={`${plusJakarta.variable} h-full antialiased`}
>
  <body className="min-h-full flex flex-col">
    {children}
  </body>
</html>
  );
}
