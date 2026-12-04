import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Liberate AI Testing Lab",
  description: "Laboratorio de evaluación web con 100 agentes especializados de inteligencia artificial.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="es"><body>{children}</body></html>;
}
