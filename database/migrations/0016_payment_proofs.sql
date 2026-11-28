-- XPLORA DARIÉN · 0016 · Pagos por Yappy o transferencia con comprobante.
-- El cliente paga por su cuenta (Yappy / ACH) y sube el comprobante en /pagar; el equipo lo revisa en Admin → Pagos.
-- Al aprobarlo se registra el cobro en booking_payments (y la reserva pasa a 'paid' si queda saldada).

CREATE TABLE payment_proofs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id   uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  method       payment_method NOT NULL CHECK (method IN ('yappy', 'transfer')),
  amount       numeric(12,2) NOT NULL CHECK (amount > 0),
  reference    text CHECK (char_length(reference) <= 120),
  -- Ruta relativa a STORAGE_DIR, bajo private/: nunca se sirve en /files, solo por la API de Admin.
  file         text NOT NULL,
  content_type text NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note  text,
  payment_id   uuid REFERENCES booking_payments(id) ON DELETE SET NULL,
  reviewed_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_proofs_status_idx ON payment_proofs(status, created_at DESC);
CREATE INDEX payment_proofs_booking_idx ON payment_proofs(booking_id);

INSERT INTO system_settings (key, value, description) VALUES
  ('payment.yappy', '""', 'Yappy: número o directorio al que pagar (p. ej. 6363-8236 · XPLORA DARIÉN)'),
  ('payment.bank', '""', 'Transferencia: banco, tipo y número de cuenta, titular'),
  ('payment.notes', '""', 'Instrucciones de pago para el cliente (anticipo, plazos, qué poner en la descripción)'),
  ('payment.notes.en', '""', 'Instrucciones de pago en inglés')
ON CONFLICT (key) DO NOTHING;
