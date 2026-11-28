-- XPLORA DARIÉN · 0015 · Fotos de los visitantes en sus opiniones.
-- Rutas relativas a STORAGE_DIR (uploads/reviews/<uuid>.jpg); se publican junto con la opinión al moderarla.
ALTER TABLE reviews ADD COLUMN photos text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(photos) <= 3);

-- Promedio de estrellas por destino (tarjetas de la portada y de la galería).
CREATE INDEX reviews_destination_published_idx ON reviews(destination_id) WHERE status = 'published';
