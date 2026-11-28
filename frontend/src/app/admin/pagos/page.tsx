import { PaymentsAdmin } from "@/features/admin/PaymentsAdmin";

export default function Page() {
  return <PaymentsAdmin />;
}

// El contenido depende de la sesión del navegador: sin validación de navegación instantánea.
export const instant = false;
