-- ============================================================
--  CONDUCTORES, FASE 2 — costo de Uber, viaje terminado por
--  trayecto y liquidaciones con valores congelados.
--
--  Requiere supabase-migrations-driver-modalities.sql (fase 1).
--  Solo AÑADE tablas y columnas; se puede correr más de una vez.
--
--  Ejecutar en el SQL Editor de Supabase:
--    1. Pruebas (elymsqzunfaovsuiqesn) primero
--    2. Producción (xqewrfxmxhvbqtovjeio) solo con el OK de Jorge,
--       y ANTES de desplegar el código que lo usa
-- ============================================================

begin;

-- Lo que cobró Uber de verdad por ese trayecto. NULL = sin anotar todavía.
alter table trip_assignments add column if not exists external_cost numeric(10,2) check (external_cost >= 0);

-- ---------- Terminado por trayecto ----------
-- leads.trip_completed queda como resumen: true cuando todos están hechos.
alter table leads add column if not exists outbound_done boolean not null default false;
alter table leads add column if not exists return_done   boolean not null default false;
update leads set outbound_done = true where trip_completed and not outbound_done;
update leads set return_done = true where trip_completed and trip_type = 'round-trip' and not return_done;

-- ---------- Liquidaciones: una por trayecto terminado ----------
-- Guarda una COPIA de nombres, porcentaje y valores: cambiar después los
-- porcentajes, el conductor o el precio no mueve un viaje ya cerrado.
create table if not exists trip_settlements (
  id             uuid primary key default gen_random_uuid(),
  -- restrict: borrar una reserva no puede borrar en silencio un pago.
  lead_id        uuid not null references leads(id) on delete restrict,
  leg            text not null check (leg in ('outbound', 'return')),
  trip_date      date not null,
  customer_name  text not null,
  route          text not null,
  provider       text not null check (provider in ('driver', 'uber')),
  driver_id      uuid references drivers(id) on delete restrict,
  driver_name    text,
  vehicle_name   text,
  modality       text check (modality in ('company_vehicle', 'own_vehicle')),
  price          numeric(10,2) not null,  -- precio del trayecto como está en la reserva
  tax_included   boolean not null,        -- ese precio ya traía el 7 % adentro
  net_amount     numeric(10,2) not null,  -- lo que se reparte, sin impuesto
  company_pct    numeric(5,2),            -- NULL en Uber
  provider_amount numeric(10,2) not null, -- para el conductor, o lo que cobró Uber
  company_amount numeric(10,2) not null,  -- negativo = pérdida
  settled_at     timestamptz not null default now(),
  paid_at        timestamptz,             -- cuándo se le pagó al conductor
  unique (lead_id, leg),
  check ((provider = 'driver') = (driver_id is not null)),
  check (provider = 'driver' or paid_at is null),
  check (provider_amount + company_amount = net_amount)
);
create index if not exists trip_settlements_date_idx on trip_settlements(trip_date);
create index if not exists trip_settlements_unpaid_idx on trip_settlements(driver_id) where paid_at is null;

alter table trip_settlements enable row level security;
drop policy if exists "Service role only trip_settlements" on trip_settlements;
create policy "Service role only trip_settlements" on trip_settlements for all using (auth.role() = 'service_role');

notify pgrst, 'reload schema';

commit;
