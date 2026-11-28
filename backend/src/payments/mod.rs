//! Pagos por Yappy o transferencia con comprobante.
//!
//! El cliente consulta su reserva con el código y el correo (`/payments/lookup`), paga por su cuenta y sube
//! el comprobante (`/payments/proof`). El equipo lo revisa en Admin → Pagos: al aprobarlo se registra el cobro
//! en `booking_payments` y, si la reserva queda saldada, pasa a `paid`.
//!
//! Los comprobantes contienen datos bancarios: se guardan en `STORAGE_DIR/private/` (que `/files` no sirve)
//! y solo se descargan por la API de Admin con sesión.
use axum::{
    Json,
    body::Bytes,
    extract::{Multipart, Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    audit,
    auth::AuthUser,
    errors::{AppError, AppResult},
    notifications,
    state::AppState,
};

pub const MAX_PROOF_BYTES: usize = 5 * 1024 * 1024;
/// Límite del cuerpo del formulario con comprobante.
pub const MAX_FORM_BYTES: usize = MAX_PROOF_BYTES + 64 * 1024;
/// Comprobantes pendientes de revisión por reserva (evita el envío masivo).
const MAX_PENDING_PER_BOOKING: i64 = 5;

#[derive(Deserialize, ToSchema)]
pub struct LookupInput {
    /// Código de reserva (XD-AAAA-NNNNNN).
    pub code: String,
    /// Correo con el que se hizo la reserva.
    pub email: String,
}

struct Booking {
    id: Uuid,
    code: String,
    status: String,
    currency: String,
    total: Decimal,
    paid: Decimal,
    package: String,
    travel_date: chrono::NaiveDate,
    name: String,
    locale: String,
}

impl Booking {
    fn pending(&self) -> Decimal {
        (self.total - self.paid).max(Decimal::ZERO)
    }
    /// Solo se cobra una reserva confirmada (disponibilidad verificada) con precio y saldo pendiente.
    fn can_pay(&self) -> bool {
        matches!(self.status.as_str(), "confirmed" | "paid") && self.total > Decimal::ZERO && self.pending() > Decimal::ZERO
    }
}

async fn find_booking(state: &AppState, code: &str, email: &str) -> AppResult<Booking> {
    let row: Option<(Uuid, String, String, String, Decimal, Decimal, String, chrono::NaiveDate, String, String)> = sqlx::query_as(
        "SELECT b.id, b.code, b.status::text, b.currency::text, b.total,
                COALESCE((SELECT sum(amount) FROM booking_payments bp WHERE bp.booking_id = b.id), 0),
                p.name, b.travel_date, cu.first_name, cu.locale
         FROM bookings b JOIN customers cu ON cu.id = b.customer_id JOIN tour_packages p ON p.id = b.package_id
         WHERE b.code = $1 AND cu.email = $2",
    )
    .bind(code.trim().to_uppercase())
    .bind(email.trim())
    .fetch_optional(&state.db)
    .await?;
    // Mismo mensaje si falla el código o el correo: no revela qué reservas existen.
    let r = row.ok_or_else(|| AppError::Unprocessable("no encontramos una reserva con ese código y correo".into()))?;
    Ok(Booking {
        id: r.0, code: r.1, status: r.2, currency: r.3, total: r.4, paid: r.5, package: r.6, travel_date: r.7, name: r.8, locale: r.9,
    })
}

async fn summary(state: &AppState, b: &Booking) -> AppResult<Value> {
    let proofs: Value = sqlx::query_scalar(
        "SELECT COALESCE(jsonb_agg(jsonb_build_object('amount', amount::text, 'method', method, 'status', status,
                'reference', reference, 'note', CASE WHEN status = 'rejected' THEN review_note END, 'date', created_at)
                ORDER BY created_at DESC), '[]')
         FROM payment_proofs WHERE booking_id = $1",
    )
    .bind(b.id)
    .fetch_one(&state.db)
    .await?;
    let en = b.locale == "en";
    let notes_en = notifications::setting(&state.db, "payment.notes.en").await;
    let notes = if en && !notes_en.is_empty() { notes_en } else { notifications::setting(&state.db, "payment.notes").await };
    Ok(json!({
        "code": b.code, "status": b.status, "package": b.package, "travelDate": b.travel_date, "name": b.name,
        "currency": b.currency, "total": b.total.to_string(), "paid": b.paid.to_string(), "pending": b.pending().to_string(),
        "canPay": b.can_pay(), "proofs": proofs,
        "instructions": {
            "yappy": notifications::setting(&state.db, "payment.yappy").await,
            "bank": notifications::setting(&state.db, "payment.bank").await,
            "notes": notes,
        },
    }))
}

/// Estado de pago de una reserva (código + correo) e instrucciones para pagar.
#[utoipa::path(post, path = "/api/v1/payments/lookup", tag = "payments", request_body = LookupInput,
    responses((status = 200, body = Object), (status = 422, body = crate::errors::ErrorBody)))]
pub async fn lookup(State(state): State<AppState>, Json(b): Json<LookupInput>) -> AppResult<Json<Value>> {
    let booking = find_booking(&state, &b.code, &b.email).await?;
    Ok(Json(summary(&state, &booking).await?))
}

#[derive(Deserialize)]
struct ProofData {
    code: String,
    email: String,
    /// yappy | transfer
    method: String,
    amount: Decimal,
    reference: Option<String>,
}

/// Tipo del comprobante según su firma (no se confía en el tipo declarado).
fn proof_kind(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("jpg", "image/jpeg"))
    } else if bytes.starts_with(b"\x89PNG") {
        Some(("png", "image/png"))
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("webp", "image/webp"))
    } else if bytes.starts_with(b"%PDF-") {
        Some(("pdf", "application/pdf"))
    } else {
        None
    }
}

/// Envía un comprobante de pago (multipart): campo `data` con `{code, email, method, amount, reference}`
/// y campo `file` (JPG, PNG, WebP o PDF de hasta 5 MB). Queda pendiente de revisión.
#[utoipa::path(post, path = "/api/v1/payments/proof", tag = "payments",
    responses((status = 201, body = Object), (status = 409, body = crate::errors::ErrorBody), (status = 422, body = crate::errors::ErrorBody)))]
pub async fn submit_proof(State(state): State<AppState>, headers: HeaderMap, mut multipart: Multipart) -> AppResult<(StatusCode, Json<Value>)> {
    let mut data: Option<ProofData> = None;
    let mut file: Option<(Bytes, &'static str, &'static str)> = None;
    while let Some(field) = multipart.next_field().await.map_err(|e| AppError::BadRequest(e.to_string()))? {
        match field.name() {
            Some("data") => {
                let text = field.text().await.map_err(|e| AppError::BadRequest(e.to_string()))?;
                data = Some(serde_json::from_str(&text).map_err(|e| AppError::BadRequest(format!("datos no válidos: {e}")))?);
            }
            Some("file") => {
                let bytes = field.bytes().await.map_err(|e| AppError::BadRequest(e.to_string()))?;
                if bytes.len() > MAX_PROOF_BYTES {
                    return Err(AppError::Unprocessable("el comprobante debe pesar menos de 5 MB".into()));
                }
                let (ext, ct) = proof_kind(&bytes).ok_or_else(|| AppError::Unprocessable("el comprobante debe ser una foto (JPG, PNG, WebP) o un PDF".into()))?;
                file = Some((bytes, ext, ct));
            }
            _ => {}
        }
    }
    let d = data.ok_or_else(|| AppError::BadRequest("falta el campo `data`".into()))?;
    let (bytes, ext, content_type) = file.ok_or_else(|| AppError::Unprocessable("adjunta el comprobante de pago".into()))?;
    if !["yappy", "transfer"].contains(&d.method.as_str()) {
        return Err(AppError::BadRequest("método de pago no válido".into()));
    }
    let reference = d.reference.as_deref().map(str::trim).filter(|r| !r.is_empty()).map(str::to_string);
    if reference.as_ref().is_some_and(|r| r.chars().count() > 120) {
        return Err(AppError::Unprocessable("la referencia es demasiado larga".into()));
    }

    let booking = find_booking(&state, &d.code, &d.email).await?;
    if !booking.can_pay() {
        return Err(AppError::Conflict(if booking.pending() == Decimal::ZERO && booking.total > Decimal::ZERO {
            "esta reserva ya está pagada".into()
        } else {
            "esta reserva aún no está confirmada; podrás pagar cuando confirmemos la disponibilidad".into()
        }));
    }
    if d.amount <= Decimal::ZERO || d.amount > booking.pending() {
        return Err(AppError::Unprocessable(format!("el monto debe ser mayor que 0 y como máximo {} {}", booking.currency, booking.pending())));
    }
    let pending_proofs: i64 = sqlx::query_scalar("SELECT count(*) FROM payment_proofs WHERE booking_id = $1 AND status = 'pending'")
        .bind(booking.id)
        .fetch_one(&state.db)
        .await?;
    if pending_proofs >= MAX_PENDING_PER_BOOKING {
        return Err(AppError::Conflict("ya tienes comprobantes en revisión; espera a que los revisemos".into()));
    }

    let id = Uuid::new_v4();
    let rel = format!("private/payments/{id}.{ext}");
    let dest = state.config.storage_dir.join(&rel);
    if let Some(dir) = dest.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| AppError::Internal(e.into()))?;
    }
    tokio::fs::write(&dest, &bytes).await.map_err(|e| AppError::Internal(e.into()))?;

    let mut tx = state.db.begin().await?;
    let res = sqlx::query(
        "INSERT INTO payment_proofs (id, booking_id, method, amount, reference, file, content_type)
         VALUES ($1, $2, $3::payment_method, $4, $5, $6, $7)",
    )
    .bind(id).bind(booking.id).bind(&d.method).bind(d.amount).bind(&reference).bind(&rel).bind(content_type)
    .execute(&mut *tx)
    .await;
    if let Err(e) = res {
        let _ = tokio::fs::remove_file(&dest).await;
        return Err(e.into());
    }
    let internal = notifications::setting(&state.db, "notify.email").await;
    if !internal.is_empty() {
        let payload = json!({"code": booking.code, "name": booking.name, "package": booking.package, "date": booking.travel_date,
            "currency": booking.currency, "amount": d.amount.to_string(), "method": d.method, "reference": reference});
        notifications::enqueue(&mut *tx, &internal, "payment_proof_new", &payload, Some(booking.id), "es").await?;
    }
    audit::log(&mut *tx, None, "create", "payment_proof", Some(id.to_string()),
        Some(json!({"booking": booking.code, "amount": d.amount.to_string(), "method": d.method})), &headers).await;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id, "status": "pending" }))))
}

#[derive(Deserialize, IntoParams)]
pub struct AdminProofQuery {
    /// pending | approved | rejected
    pub status: Option<String>,
}

/// Comprobantes de pago para revisar.
#[utoipa::path(get, path = "/api/v1/admin/payments/proofs", tag = "payments", security(("bearer" = [])), params(AdminProofQuery),
    responses((status = 200, body = Vec<Object>)))]
pub async fn admin_list(State(state): State<AppState>, user: AuthUser, Query(q): Query<AdminProofQuery>) -> AppResult<Json<Value>> {
    user.require("finance.write")?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', pp.id, 'bookingId', b.id, 'code', b.code, 'bookingStatus', b.status,
            'customer', cu.first_name || ' ' || cu.last_name, 'email', cu.email, 'phone', cu.phone,
            'package', p.name, 'travelDate', b.travel_date, 'currency', b.currency, 'total', b.total::text,
            'paid', COALESCE((SELECT sum(amount) FROM booking_payments bp WHERE bp.booking_id = b.id), 0)::text,
            'amount', pp.amount::text, 'method', pp.method, 'reference', pp.reference, 'contentType', pp.content_type,
            'status', pp.status, 'reviewNote', pp.review_note, 'createdAt', pp.created_at, 'reviewedAt', pp.reviewed_at)
         FROM payment_proofs pp JOIN bookings b ON b.id = pp.booking_id
         JOIN customers cu ON cu.id = b.customer_id JOIN tour_packages p ON p.id = b.package_id
         WHERE ($1::text IS NULL OR pp.status = $1) ORDER BY pp.created_at DESC LIMIT 200",
    )
    .bind(q.status)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(Value::Array(rows)))
}

/// Descarga el archivo del comprobante (solo con sesión de Admin).
#[utoipa::path(get, path = "/api/v1/admin/payments/proofs/{id}/file", tag = "payments", security(("bearer" = [])),
    params(("id" = Uuid, Path)), responses((status = 200, description = "imagen o PDF")))]
pub async fn admin_file(State(state): State<AppState>, user: AuthUser, Path(id): Path<Uuid>) -> AppResult<Response> {
    user.require("finance.write")?;
    let row: Option<(String, String)> = sqlx::query_as("SELECT file, content_type FROM payment_proofs WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.db)
        .await?;
    let (file, ct) = row.ok_or(AppError::NotFound("comprobante"))?;
    let bytes = tokio::fs::read(state.config.storage_dir.join(&file)).await.map_err(|_| AppError::NotFound("archivo del comprobante"))?;
    let mut res = bytes.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(&ct).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    Ok(res)
}

#[derive(Deserialize, ToSchema)]
pub struct ReviewInput {
    /// approve | reject
    pub action: String,
    /// Motivo (obligatorio al rechazar; el cliente lo ve en /pagar).
    pub note: Option<String>,
}

/// Aprueba (registra el cobro) o rechaza un comprobante.
#[utoipa::path(post, path = "/api/v1/admin/payments/proofs/{id}/review", tag = "payments", security(("bearer" = [])),
    params(("id" = Uuid, Path)), request_body = ReviewInput, responses((status = 200, body = Object), (status = 409, body = crate::errors::ErrorBody)))]
pub async fn admin_review(State(state): State<AppState>, user: AuthUser, headers: HeaderMap, Path(id): Path<Uuid>, Json(b): Json<ReviewInput>) -> AppResult<Json<Value>> {
    user.require("finance.write")?;
    let note = b.note.as_deref().map(str::trim).filter(|n| !n.is_empty()).map(str::to_string);
    let mut tx = state.db.begin().await?;
    let row: Option<(Uuid, String, Decimal, Option<String>, String)> = sqlx::query_as(
        "SELECT booking_id, method::text, amount, reference, status FROM payment_proofs WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (booking_id, method, amount, reference, status) = row.ok_or(AppError::NotFound("comprobante"))?;
    if status != "pending" {
        return Err(AppError::Conflict("este comprobante ya fue revisado".into()));
    }
    let info: (String, String, String, String, String, Decimal, String) = sqlx::query_as(
        "SELECT b.status::text, b.code, cu.email::text, cu.first_name, cu.locale, b.total, b.currency::text
         FROM bookings b JOIN customers cu ON cu.id = b.customer_id WHERE b.id = $1 FOR UPDATE OF b",
    )
    .bind(booking_id)
    .fetch_one(&mut *tx)
    .await?;
    let (booking_status, code, email, name, locale, total, currency) = info;

    let (result, fully_paid) = match b.action.as_str() {
        "approve" => {
            if !matches!(booking_status.as_str(), "confirmed" | "paid" | "completed") {
                return Err(AppError::Conflict("confirma la reserva antes de aprobar pagos".into()));
            }
            let payment_id: Uuid = sqlx::query_scalar(
                "INSERT INTO booking_payments (booking_id, amount, method, paid_on, reference, note, created_by)
                 VALUES ($1, $2, $3::payment_method, current_date, $4, $5, $6) RETURNING id",
            )
            .bind(booking_id).bind(amount).bind(&method).bind(&reference)
            .bind(note.clone().unwrap_or_else(|| "Comprobante enviado desde la web".into())).bind(user.id())
            .fetch_one(&mut *tx)
            .await?;
            sqlx::query("UPDATE payment_proofs SET status = 'approved', payment_id = $2, review_note = $3, reviewed_by = $4, reviewed_at = now() WHERE id = $1")
                .bind(id).bind(payment_id).bind(&note).bind(user.id())
                .execute(&mut *tx)
                .await?;
            let paid: Decimal = sqlx::query_scalar("SELECT COALESCE(sum(amount), 0) FROM booking_payments WHERE booking_id = $1")
                .bind(booking_id)
                .fetch_one(&mut *tx)
                .await?;
            let fully_paid = total > Decimal::ZERO && paid >= total;
            if fully_paid && booking_status == "confirmed" {
                sqlx::query("SELECT set_config('app.user_id', $1, true), set_config('app.status_note', 'Pago completo verificado', true)")
                    .bind(user.id().to_string())
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("UPDATE bookings SET status = 'paid' WHERE id = $1").bind(booking_id).execute(&mut *tx).await?;
            }
            ("approved", fully_paid)
        }
        "reject" => {
            if note.is_none() {
                return Err(AppError::Unprocessable("indica el motivo del rechazo; el cliente lo verá".into()));
            }
            sqlx::query("UPDATE payment_proofs SET status = 'rejected', review_note = $2, reviewed_by = $3, reviewed_at = now() WHERE id = $1")
                .bind(id).bind(&note).bind(user.id())
                .execute(&mut *tx)
                .await?;
            ("rejected", false)
        }
        _ => return Err(AppError::BadRequest("acción no válida (approve | reject)".into())),
    };
    let payload = json!({"code": code, "name": name, "amount": amount.to_string(), "currency": currency, "fully_paid": fully_paid, "note": note});
    let template = if result == "approved" { "payment_approved" } else { "payment_rejected" };
    notifications::enqueue(&mut *tx, &email, template, &payload, Some(booking_id), &locale).await?;
    audit::log(&mut *tx, Some(user.id()), "review", "payment_proof", Some(id.to_string()),
        Some(json!({"result": result, "amount": amount.to_string(), "booking": code})), &headers).await;
    tx.commit().await?;
    Ok(Json(json!({ "status": result, "bookingPaid": fully_paid })))
}

#[cfg(test)]
mod tests {
    use super::proof_kind;

    #[test]
    fn detects_proof_by_signature() {
        assert_eq!(proof_kind(b"%PDF-1.7 ...").map(|k| k.0), Some("pdf"));
        assert_eq!(proof_kind(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 0]).map(|k| k.0), Some("jpg"));
        assert!(proof_kind(b"<html>no</html>").is_none());
        assert!(proof_kind(b"").is_none());
    }
}
