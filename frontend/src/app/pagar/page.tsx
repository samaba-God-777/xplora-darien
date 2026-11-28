import type { Metadata } from "next";
import { Suspense } from "react";
import { PaymentPage } from "@/features/site/PaymentPage";

export const metadata: Metadata = {
  title: "Pagar mi reserva",
  description: "Paga tu reserva de XPLORA DARIÉN por Yappy o transferencia y envía el comprobante.",
  robots: { index: false },
};

export default function PagarPage() {
  return (
    <Suspense fallback={<div className="min-h-svh bg-sand-50" />}>
      <PaymentPage />
    </Suspense>
  );
}
