"use client";

import { useQuery } from "@tanstack/react-query";
import { ApiError, API_URL, apiGet } from "@/services/api";

/** Promedio de estrellas y nº de opiniones publicadas por slug de destino. */
export type DestinationRatings = Record<string, { average: string; count: number }>;

export function useDestinationRatings() {
  return useQuery({
    queryKey: ["destination-ratings"],
    queryFn: ({ signal }) => apiGet<DestinationRatings>("/reviews/destinations", { signal }),
    staleTime: 5 * 60_000,
  });
}

export const MAX_REVIEW_PHOTOS = 3;
const MAX_SIDE = 1600;

/**
 * Reduce la foto a 1600 px como máximo y la vuelve a codificar en JPEG.
 * Al redibujarla en un canvas se descartan los metadatos EXIF (incluida la ubicación GPS del teléfono)
 * y se aplica la orientación correcta. Funciona también con fotos HEIC en Safari.
 */
export async function compressPhoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas no disponible");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no se pudo procesar la foto"))), "image/jpeg", 0.85),
  );
}

/** Envía la opinión con sus fotos (multipart) a /reviews/form. */
export async function postReviewWithPhotos<T>(review: unknown, photos: Blob[]): Promise<T> {
  const form = new FormData();
  form.append("review", JSON.stringify(review));
  photos.forEach((p, i) => form.append("photo", p, `foto-${i + 1}.jpg`));
  const res = await fetch(`${API_URL}/reviews/form`, { method: "POST", body: form });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "http_error", data?.error?.message ?? res.statusText);
  return data as T;
}
