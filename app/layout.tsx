import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const plusJakarta = localFont({
  src: "./fonts/plus-jakarta-sans/PlusJakartaSans[wght].ttf",
  variable: "--font-plus-jakarta",
  weight: "400 700",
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
