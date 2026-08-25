import type { Metadata } from 'next'
import { Atkinson_Hyperlegible, IBM_Plex_Mono, Source_Serif_4 } from 'next/font/google'
import './globals.css'

// Atkinson Hyperlegible is designed by the Braille Institute specifically to
// maximize character distinction for low-vision readers — a deliberate fit
// for an audience that includes elderly relatives, used for all body copy
// and controls. Source Serif 4 carries the page titles only: a warm,
// restrained display face that reads like a family record book without
// leaning on the higher-contrast display serifs this kind of app defaults
// to. IBM Plex Mono carries dates, figures and uppercase micro-labels, where
// tabular figures and a distinct voice from body prose matter more than the
// 18px reading floor.
const bodyFont = Atkinson_Hyperlegible({
  variable: '--font-atkinson',
  weight: ['400', '700'],
  subsets: ['latin'],
})

const displayFont = Source_Serif_4({
  variable: '--font-source-serif',
  subsets: ['latin'],
})

const monoFont = IBM_Plex_Mono({
  variable: '--font-ibm-plex-mono',
  weight: ['400', '500'],
  subsets: ['latin'],
})

export const metadata: Metadata = {
  title: 'Family Tree',
  description: 'A family tree, kept by the family.',
}

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${bodyFont.variable} ${displayFont.variable} ${monoFont.variable}`}>
      <body>{children}</body>
    </html>
  )
}
