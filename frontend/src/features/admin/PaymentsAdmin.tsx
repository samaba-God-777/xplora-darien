"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileText, Loader2, XCircle } from "lucide-react";
import { API_URL } from "@/services/api";
import { useSession } from "./session";
import { Empty, ErrorText, PageHeader } from "./ui";

interface ProofRow {
  id: string; bookingId: string; code: string; bookingStatus: string; customer: string; email: string; phone: string;
  package: string; travelDate: string; currency: string; total: string; paid: string;
  amount: string; method: "yappy" | "transfer"; reference: string | null; contentType: string;
  status: "pending" | "approved" | "rejected"; reviewNote: string | null; createdAt: string; reviewedAt: string | null;
}
const TABS = [["pending", "Por revisar"], ["approved", "Aprobados"], ["rejected", "Rechazados"]] as const;

/** Archivo del comprobante: se descarga con la sesión (no es público) y se muestra desde un blob local. */
function ProofFile({ id, contentType, label }: { id: string; contentType: string; label: string }) {
  const { session } = useSession();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!session) return;
    let objectUrl: string | null = null;
    const ctrl = new AbortController();
    fetch(`${API_URL}/admin/payments/proofs/${id}/file`, { headers: { Authorization: `Bearer ${session.token}` }, signal: ctrl.signal })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => setUrl((objectUrl = URL.createObjectURL(b))))
      .catch((e) => e.name !== "AbortError" && setFailed(true));
    return () => {
      ctrl.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, session]);

  if (failed) return <p className="text-xs text-red-700">No se pudo cargar el comprobante.</p>;
  if (!url) return <div className="grid size-32 place-items-center rounded-xl bg-sand-100"><Loader2 className="size-5 animate-spin text-forest-800" /></div>;
  if (contentType === "application/pdf") {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl bg-sand-100 px-4 py-3 text-sm font-semibold text-forest-900 hover:bg-sand-200">
        <FileText className="size-5" /> Ver PDF
      </a>
    );
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="block w-32 overflow-hidden rounded-xl ring-1 ring-forest-900/10 hover:ring-forest-700">
      {/* eslint-disable-next-line @next/next/no-img-element -- blob privado descargado con la sesión */}
      <img src={url} alt={label} className="h-40 w-full object-cover" />
    </a>
  );
}

export function PaymentsAdmin() {
  const { api } = useSession();
  const qc = useQueryClient();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("pending");
  const [rejecting, setRejecting] = useState<{ id: string; note: string } | null>(null);
  const list = useQuery({ queryKey: ["admin-proofs", tab], queryFn: () => api<ProofRow[]>(`/admin/payments/proofs?status=${tab}`) });
  const review = useMutation({
    mutationFn: ({ id, action, note }: { id: string; action: "approve" | "reject"; note?: string }) =>
      api<{ status: string; bookingPaid: boolean }>(`/admin/payments/proofs/${id}/review`, { method: "POST", json: { action, note } }),
    onSuccess: () => {
      setRejecting(null);
      qc.invalidateQueries({ queryKey: ["admin-proofs"] });
      qc.invalidateQueries({ queryKey: ["admin-bookings"] });
    },
  });
  const money = (c: string, v: string) => `${c} ${Number(v).toLocaleString("es-PA", { minimumFractionDigits: 2 })}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pagos"
        subtitle="Comprobantes de Yappy y transferencia que envían los clientes en /pagar. Comprueba el ingreso en tu Yappy o banco antes de aprobar: al aprobar se registra el cobro y, si la reserva queda saldada, pasa a Pagada."
      />
      <div className="flex gap-1.5">
        {TABS.map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${tab === k ? "bg-forest-800 text-gold-300" : "bg-white text-forest-900 ring-1 ring-forest-900/10"}`}>{l}</button>
        ))}
      </div>
      <ErrorText error={list.error || review.error} />
      {list.data?.length === 0 && <Empty>No hay comprobantes en esta lista. Los clientes los envían desde /pagar cuando su reserva está confirmada.</Empty>}
      <ul className="grid gap-4 xl:grid-cols-2">
        {list.data?.map((p) => {
          const pending = Math.max(0, Number(p.total) - Number(p.paid));
          return (
            <li key={p.id} className="flex gap-4 rounded-2xl bg-white p-5 ring-1 ring-forest-900/5">
              <ProofFile id={p.id} contentType={p.contentType} label={`Comprobante de ${p.customer}`} />
              <div className="min-w-0 flex-1 space-y-2 text-sm">
                <p className="font-display text-2xl text-forest-900">{money(p.currency, p.amount)} <span className="text-sm font-sans font-semibold text-earth-600">· {p.method === "yappy" ? "Yappy" : "Transferencia"}</span></p>
                {p.reference && <p className="text-xs text-earth-700">Referencia: <strong>{p.reference}</strong></p>}
                <p>
                  <strong className="text-forest-900">{p.code}</strong> · {p.package}
                </p>
                <p className="text-xs text-earth-600">{p.customer} · {p.email} · {p.phone}</p>
                <p className="text-xs text-earth-600">
                  Total {money(p.currency, p.total)} · pagado {money(p.currency, p.paid)} · pendiente {money(p.currency, String(pending))} · reserva <strong>{p.bookingStatus}</strong>
                </p>
                <p className="text-xs text-earth-500">Enviado {new Date(p.createdAt).toLocaleString("es-PA")}</p>
                {p.reviewNote && <p className="text-xs text-earth-700">Nota: {p.reviewNote}</p>}
                {p.status === "pending" && (
                  rejecting?.id === p.id ? (
                    <div className="space-y-2">
                      <label className="block text-xs font-bold uppercase tracking-wider text-forest-800" htmlFor={`rej-${p.id}`}>Motivo del rechazo (lo verá el cliente)</label>
                      <input id={`rej-${p.id}`} autoFocus className="w-full rounded-xl border border-forest-900/15 px-3 py-2 text-sm" value={rejecting.note}
                        onChange={(e) => setRejecting({ id: p.id, note: e.target.value })} placeholder="Ej.: no encontramos el pago en Yappy; el monto no coincide" />
                      <div className="flex gap-2">
                        <button disabled={!rejecting.note.trim() || review.isPending} onClick={() => review.mutate({ id: p.id, action: "reject", note: rejecting.note })}
                          className="rounded-full bg-red-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">Rechazar</button>
                        <button onClick={() => setRejecting(null)} className="rounded-full px-4 py-2 text-xs font-semibold text-forest-900 hover:bg-sand-100">Cancelar</button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button disabled={review.isPending} onClick={() => review.mutate({ id: p.id, action: "approve" })}
                        className="inline-flex items-center gap-1 rounded-full bg-forest-800 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
                        <CheckCircle2 className="size-4" /> Aprobar y registrar cobro
                      </button>
                      <button onClick={() => setRejecting({ id: p.id, note: "" })} className="inline-flex items-center gap-1 rounded-full px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50">
                        <XCircle className="size-4" /> Rechazar
                      </button>
                    </div>
                  )
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
