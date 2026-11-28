"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Building2, CheckCircle2, Clock, Copy, FileText, Loader2, Smartphone, Upload, XCircle } from "lucide-react";
import { ApiError, API_URL } from "@/services/api";
import { apiPost, fmtDate } from "@/features/packages/api";
import { useT } from "@/i18n/locale";
import { compressPhoto } from "./reviews-media";

interface Proof { amount: string; method: "yappy" | "transfer"; status: "pending" | "approved" | "rejected"; reference: string | null; note: string | null; date: string }
interface PaymentInfo {
  code: string; status: string; package: string; travelDate: string; name: string;
  currency: string; total: string; paid: string; pending: string; canPay: boolean;
  proofs: Proof[];
  instructions: { yappy: string; bank: string; notes: string };
}

const MAX_PROOF_BYTES = 5 * 1024 * 1024;

async function sendProof(data: unknown, file: Blob, name: string) {
  const form = new FormData();
  form.append("data", JSON.stringify(data));
  form.append("file", file, name);
  const res = await fetch(`${API_URL}/payments/proof`, { method: "POST", body: form });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? "http_error", body?.error?.message ?? res.statusText);
}

/** /pagar: el cliente consulta su reserva (código + correo), ve cómo pagar y sube el comprobante. */
export function PaymentPage() {
  const params = useSearchParams();
  const { locale, t } = useT();
  const [code, setCode] = useState(params.get("codigo") ?? "");
  const [email, setEmail] = useState("");
  const [info, setInfo] = useState<PaymentInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const lookup = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      // POST (no GET): el correo no debe quedar en la URL ni en los registros del servidor.
      setInfo(await apiPost<PaymentInfo>("/payments/lookup", { code, email }));
    } catch (e) {
      setInfo(null);
      setErr(e instanceof ApiError ? e.message : t("No se pudo consultar la reserva", "Could not look up the booking"));
    } finally {
      setBusy(false);
    }
  };

  const field = "w-full rounded-xl border border-forest-900/15 bg-white px-3.5 py-2.5 text-base outline-none focus:border-forest-700 sm:text-sm";
  const lbl = "mb-1 block text-xs font-bold uppercase tracking-wider text-forest-800";

  return (
    <main className="min-h-[80svh] bg-sand-50 px-5 py-12 sm:px-10">
      <div className="mx-auto max-w-3xl">
        <Link href="/" className="inline-flex items-center gap-2 text-sm font-semibold text-forest-800 hover:underline"><ArrowLeft className="size-4" /> {t("Inicio", "Home")}</Link>
        <h1 className="mt-6 font-display text-5xl text-forest-900">{t("Pagar mi reserva", "Pay my booking")}</h1>
        <p className="mt-2 text-earth-700">
          {t("Paga por Yappy o transferencia y envíanos el comprobante. Lo revisamos y te confirmamos por correo.", "Pay by Yappy or bank transfer and send us the receipt. We'll review it and confirm by email.")}
        </p>

        <form onSubmit={lookup} className="mt-8 grid gap-4 rounded-3xl bg-white p-6 ring-1 ring-forest-900/5 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div>
            <label className={lbl} htmlFor="pay-code">{t("Código de reserva", "Booking code")}</label>
            <input id="pay-code" className={`${field} uppercase`} placeholder="XD-2026-000001" value={code} onChange={(e) => setCode(e.target.value)} required autoComplete="off" />
          </div>
          <div>
            <label className={lbl} htmlFor="pay-email">{t("Correo de la reserva", "Booking email")}</label>
            <input id="pay-email" type="email" className={field} value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </div>
          <button disabled={busy} className="inline-flex items-center justify-center gap-2 rounded-full bg-forest-800 px-6 py-3 text-sm font-bold text-white hover:bg-forest-700 disabled:opacity-60">
            {busy && <Loader2 className="size-4 animate-spin" />} {t("Consultar", "Look up")}
          </button>
          {err && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700 sm:col-span-3" role="alert">{err}</p>}
        </form>

        {info && <PaymentDetails info={info} email={email} locale={locale} onChange={() => void lookup()} />}
      </div>
    </main>
  );
}

function PaymentDetails({ info, email, locale, onChange }: { info: PaymentInfo; email: string; locale: "es" | "en"; onChange: () => void }) {
  const { t } = useT();
  const money = (v: string) => `${info.currency} ${Number(v).toLocaleString(locale === "en" ? "en-US" : "es-PA", { minimumFractionDigits: 2 })}`;
  const settled = Number(info.total) > 0 && Number(info.pending) === 0;
  const waiting = ["received", "pending", "quoting"].includes(info.status);

  return (
    <div className="mt-8 space-y-6">
      <section className="rounded-3xl bg-white p-6 ring-1 ring-forest-900/5" aria-labelledby="pay-summary">
        <h2 id="pay-summary" className="font-display text-3xl text-forest-900">{info.package}</h2>
        <p className="mt-1 text-sm text-earth-700">{info.code} · {fmtDate(info.travelDate, locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
        <dl className="mt-5 grid grid-cols-3 gap-3 text-center">
          {[[t("Total", "Total"), info.total], [t("Pagado", "Paid"), info.paid], [t("Pendiente", "Balance"), info.pending]].map(([k, v], i) => (
            <div key={k} className={`rounded-2xl p-3 ${i === 2 && Number(v) > 0 ? "bg-gold-100" : "bg-sand-50"}`}>
              <dt className="text-xs font-bold uppercase tracking-wider text-earth-600">{k}</dt>
              <dd className="mt-1 font-display text-xl text-forest-900 sm:text-2xl">{money(v)}</dd>
            </div>
          ))}
        </dl>
        {settled && <p className="mt-4 flex items-center gap-2 rounded-xl bg-forest-50 p-3 text-sm font-semibold text-forest-900"><CheckCircle2 className="size-5" /> {t("Tu reserva está pagada. ¡Nos vemos en Darién!", "Your booking is paid. See you in Darién!")}</p>}
        {waiting && (
          <p className="mt-4 flex items-start gap-2 rounded-xl bg-sand-100 p-3 text-sm text-earth-800">
            <Clock className="mt-0.5 size-5 shrink-0" />
            {t("Estamos verificando la disponibilidad (guías, transporte y cupo). Cuando confirmemos tu reserva te avisaremos y podrás pagar aquí.", "We're checking availability (guides, transport and spots). Once we confirm your booking we'll let you know and you can pay here.")}
          </p>
        )}
        {info.status === "cancelled" && <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{t("Esta reserva está cancelada. Si crees que es un error, escríbenos.", "This booking is cancelled. If you think this is a mistake, write to us.")}</p>}
      </section>

      {info.canPay && (
        <>
          <Instructions info={info} />
          <ProofForm info={info} email={email} onSent={onChange} />
        </>
      )}

      {info.proofs.length > 0 && (
        <section className="rounded-3xl bg-white p-6 ring-1 ring-forest-900/5" aria-labelledby="pay-history">
          <h2 id="pay-history" className="font-display text-2xl text-forest-900">{t("Comprobantes enviados", "Receipts sent")}</h2>
          <ul className="mt-4 divide-y divide-forest-900/5">
            {info.proofs.map((p, i) => (
              <li key={i} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                <div>
                  <p className="font-semibold text-forest-900">{money(p.amount)} · {p.method === "yappy" ? "Yappy" : t("Transferencia", "Transfer")}</p>
                  <p className="text-xs text-earth-600">{fmtDate(p.date.slice(0, 10), locale, { day: "numeric", month: "short", year: "numeric" })}{p.reference ? ` · ${p.reference}` : ""}</p>
                  {p.status === "rejected" && p.note && <p className="mt-1 text-xs text-red-700">{t("Motivo", "Reason")}: {p.note}</p>}
                </div>
                <ProofStatus status={p.status} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ProofStatus({ status }: { status: Proof["status"] }) {
  const { t } = useT();
  const map = {
    pending: [Clock, t("En revisión", "Under review"), "bg-gold-100 text-earth-800"],
    approved: [CheckCircle2, t("Aprobado", "Approved"), "bg-forest-50 text-forest-900"],
    rejected: [XCircle, t("Rechazado", "Rejected"), "bg-red-50 text-red-700"],
  } as const;
  const [Icon, text, cls] = map[status];
  return <span className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold ${cls}`}><Icon className="size-3.5" /> {text}</span>;
}

function CopyButton({ text }: { text: string }) {
  const { t } = useT();
  const [ok, setOk] = useState(false);
  return (
    <button type="button" onClick={() => navigator.clipboard?.writeText(text).then(() => (setOk(true), setTimeout(() => setOk(false), 1500)))}
      className="inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold text-forest-800 ring-1 ring-forest-900/15 hover:bg-sand-50">
      {ok ? <CheckCircle2 className="size-3.5" /> : <Copy className="size-3.5" />} {ok ? t("Copiado", "Copied") : t("Copiar", "Copy")}
    </button>
  );
}

function Instructions({ info }: { info: PaymentInfo }) {
  const { t } = useT();
  const { yappy, bank, notes } = info.instructions;
  if (!yappy && !bank) {
    return <p className="rounded-3xl bg-white p-6 text-sm text-earth-700 ring-1 ring-forest-900/5">{t("Escríbenos por WhatsApp para coordinar el pago.", "Write to us on WhatsApp to arrange the payment.")}</p>;
  }
  return (
    <section className="space-y-4 rounded-3xl bg-white p-6 ring-1 ring-forest-900/5" aria-labelledby="pay-how">
      <h2 id="pay-how" className="font-display text-2xl text-forest-900">{t("Cómo pagar", "How to pay")}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {yappy && (
          <div className="rounded-2xl bg-sand-50 p-4">
            <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-forest-800"><Smartphone className="size-4" /> Yappy</p>
            <div className="mt-2 flex items-start justify-between gap-2"><p className="font-semibold text-forest-900">{yappy}</p><CopyButton text={yappy} /></div>
          </div>
        )}
        {bank && (
          <div className="rounded-2xl bg-sand-50 p-4">
            <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-forest-800"><Building2 className="size-4" /> {t("Transferencia", "Bank transfer")}</p>
            <div className="mt-2 flex items-start justify-between gap-2"><p className="whitespace-pre-line text-sm text-forest-900">{bank}</p><CopyButton text={bank} /></div>
          </div>
        )}
      </div>
      <p className="text-sm text-earth-700">
        {t("Escribe tu código ", "Write your code ")}<strong className="text-forest-900">{info.code}</strong>{t(" en la descripción del pago.", " in the payment description.")}
      </p>
      {notes && <p className="whitespace-pre-line text-sm text-earth-700">{notes}</p>}
    </section>
  );
}

function ProofForm({ info, email, onSent }: { info: PaymentInfo; email: string; onSent: () => void }) {
  const { t } = useT();
  const methods = [info.instructions.yappy && "yappy", info.instructions.bank && "transfer"].filter(Boolean) as ("yappy" | "transfer")[];
  const [method, setMethod] = useState<"yappy" | "transfer">(methods[0] ?? "yappy");
  const [amount, setAmount] = useState(info.pending);
  const [reference, setReference] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const field = "w-full rounded-xl border border-forest-900/15 bg-white px-3.5 py-2.5 text-base outline-none focus:border-forest-700 sm:text-sm";
  const lbl = "mb-1 block text-xs font-bold uppercase tracking-wider text-forest-800";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const n = Number(amount);
    if (!(n > 0) || n > Number(info.pending)) return setErr(t(`El monto debe ser mayor que 0 y como máximo ${info.currency} ${info.pending}.`, `The amount must be above 0 and at most ${info.currency} ${info.pending}.`));
    if (!file) return setErr(t("Adjunta la captura o el PDF del comprobante.", "Attach the screenshot or PDF of the receipt."));
    setBusy(true);
    try {
      const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      // Las fotos se reducen y se vuelven a codificar (sin metadatos); los PDF se envían tal cual.
      const blob = isPdf ? file : await compressPhoto(file);
      if (blob.size > MAX_PROOF_BYTES) throw new Error(t("El archivo pesa más de 5 MB.", "The file is larger than 5 MB."));
      await sendProof({ code: info.code, email, method, amount: n.toFixed(2), reference }, blob, isPdf ? "comprobante.pdf" : "comprobante.jpg");
      setSent(true);
      setFile(null);
      setReference("");
      onSent();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("No se pudo enviar el comprobante", "Could not send the receipt"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-3xl bg-white p-6 ring-1 ring-forest-900/5" aria-labelledby="pay-send">
      <h2 id="pay-send" className="font-display text-2xl text-forest-900">{t("Envíanos tu comprobante", "Send us your receipt")}</h2>
      {sent && <p className="mt-3 flex items-center gap-2 rounded-xl bg-forest-50 p-3 text-sm text-forest-900" role="status"><CheckCircle2 className="size-5" /> {t("¡Recibido! Lo revisaremos y te confirmaremos por correo.", "Received! We'll review it and confirm by email.")}</p>}
      <form onSubmit={submit} className="mt-4 grid gap-4 sm:grid-cols-2">
        {methods.length > 1 && (
          <fieldset className="sm:col-span-2">
            <legend className={lbl}>{t("Pagaste con", "You paid with")}</legend>
            <div className="flex gap-2">
              {methods.map((m) => (
                <label key={m} className={`cursor-pointer rounded-full px-4 py-2 text-sm font-semibold ring-1 ${method === m ? "bg-forest-800 text-white ring-forest-800" : "text-forest-900 ring-forest-900/15"}`}>
                  <input type="radio" name="method" value={m} checked={method === m} onChange={() => setMethod(m)} className="sr-only" />
                  {m === "yappy" ? "Yappy" : t("Transferencia", "Transfer")}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div>
          <label className={lbl} htmlFor="pay-amount">{t("Monto pagado", "Amount paid")} ({info.currency})</label>
          <input id="pay-amount" type="number" inputMode="decimal" step="0.01" min="0.01" max={info.pending} className={field} value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </div>
        <div>
          <label className={lbl} htmlFor="pay-ref">{t("Nº de confirmación (opcional)", "Confirmation no. (optional)")}</label>
          <input id="pay-ref" maxLength={120} className={field} value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <span className={lbl}>{t("Comprobante (captura o PDF)", "Receipt (screenshot or PDF)")}</span>
          <label htmlFor="pay-file" className="flex cursor-pointer items-center gap-3 rounded-xl border-2 border-dashed border-forest-900/20 p-4 text-sm text-forest-900 hover:border-forest-700 hover:bg-sand-50 focus-within:border-forest-700">
            {file ? <FileText className="size-5 shrink-0" /> : <Upload className="size-5 shrink-0" />}
            <span className="truncate">{file ? file.name : t("Elegir archivo…", "Choose file…")}</span>
            <input id="pay-file" type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        </div>
        {err && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700 sm:col-span-2" role="alert">{err}</p>}
        <button disabled={busy} className="inline-flex items-center justify-center gap-2 rounded-full bg-gold-400 px-6 py-3 text-sm font-extrabold uppercase tracking-wider text-forest-950 hover:bg-gold-300 disabled:opacity-60 sm:col-span-2">
          {busy && <Loader2 className="size-4 animate-spin" />} {t("Enviar comprobante", "Send receipt")}
        </button>
      </form>
    </section>
  );
}
