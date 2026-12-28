-- ============================================================
--  CONDUCTORES, FASE 1 — modalidades, vehículos, porcentajes y
--  asignación por trayecto (ida / vuelta), incluido Uber.
--
--  Solo AÑADE tablas y columnas; no borra ni cambia datos existentes.
--  Se puede correr más de una vez sin duplicar nada.
--
--  Ejecutar en el SQL Editor de Supabase:
--    1. Pruebas (elymsqzunfaovsuiqesn) primero
--    2. Producción (xqewrfxmxhvbqtovjeio) solo con el OK de Jorge,
--       y ANTES de desplegar el código que lo usa
-- ============================================================

begin;

create extension if not exists pgcrypto;

-- ---------- Vehículos ----------
create table if not exists vehicles (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  vehicle_type  text not null,
  license_plate text,
  owner         text not null default 'company' check (owner in ('company', 'driver')),
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

-- ---------- Conductores ----------
-- modality NULL = sin clasificar todavía (los conductores que ya existían).
alter table drivers add column if not exists modality text
  check (modality in ('company_vehicle', 'own_vehicle'));
alter table drivers add column if not exists vehicle_id uuid references vehicles(id) on delete set null;
-- Los conductores ya no se borran, se desactivan: así no se pierde su historial.
alter table drivers add column if not exists active boolean not null default true;

-- ---------- Porcentajes (la parte del conductor es 100 - company_pct) ----------
create table if not exists commission_rates (
  modality    text primary key check (modality in ('company_vehicle', 'own_vehicle')),
  company_pct numeric(5,2) not null check (company_pct >= 0 and company_pct <= 100),
  updated_at  timestamptz not null default now()
);
insert into commission_rates (modality, company_pct)
values ('company_vehicle', 60), ('own_vehicle', 40)
on conflict (modality) do nothing;

-- ---------- Precio de la ida ----------
-- NULL = mitad y mitad. La vuelta siempre es amount_usd - outbound_amount,
-- así las dos partes nunca dejan de sumar el total.
alter table leads add column if not exists outbound_amount numeric(10,2) check (outbound_amount >= 0);

-- ---------- Asignación por trayecto ----------
create table if not exists trip_assignments (
  id         uuid primary key default gen_random_uuid(),
  lead_id    uuid not null references leads(id) on delete cascade,
  leg        text not null check (leg in ('outbound', 'return')),
  provider   text not null check (provider in ('driver', 'uber')),
  driver_id  uuid references drivers(id) on delete restrict,
  vehicle_id uuid references vehicles(id) on delete set null,
  modality   text check (modality in ('company_vehicle', 'own_vehicle')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (lead_id, leg),
  check ((provider = 'driver') = (driver_id is not null))
);
create index if not exists trip_assignments_driver_idx on trip_assignments(driver_id);

-- ---------- Historial de reasignaciones ----------
create table if not exists trip_assignment_history (
  id         uuid primary key default gen_random_uuid(),
  lead_id    uuid not null references leads(id) on delete cascade,
  leg        text not null check (leg in ('outbound', 'return')),
  from_label text not null,
  to_label   text not null,
  reason     text,
  created_at timestamptz not null default now()
);
create index if not exists trip_assignment_history_lead_idx on trip_assignment_history(lead_id, created_at desc);

-- ---------- Traer las asignaciones que ya existían ----------
-- Hasta hoy un conductor cubría toda la reserva, así que se copia a ambos trayectos.
insert into trip_assignments (lead_id, leg, provider, driver_id)
select l.id, 'outbound', 'driver', d.id
from leads l join drivers d on d.id = l.assigned_driver_id
on conflict (lead_id, leg) do nothing;

insert into trip_assignments (lead_id, leg, provider, driver_id)
select l.id, 'return', 'driver', d.id
from leads l join drivers d on d.id = l.assigned_driver_id
where l.trip_type = 'round-trip'
on conflict (lead_id, leg) do nothing;

-- ---------- Seguridad: solo el servidor ----------
alter table vehicles                enable row level security;
alter table commission_rates        enable row level security;
alter table trip_assignments        enable row level security;
alter table trip_assignment_history enable row level security;

drop policy if exists "Service role only vehicles" on vehicles;
create policy "Service role only vehicles" on vehicles for all using (auth.role() = 'service_role');
drop policy if exists "Service role only commission_rates" on commission_rates;
create policy "Service role only commission_rates" on commission_rates for all using (auth.role() = 'service_role');
drop policy if exists "Service role only trip_assignments" on trip_assignments;
create policy "Service role only trip_assignments" on trip_assignments for all using (auth.role() = 'service_role');
drop policy if exists "Service role only trip_assignment_history" on trip_assignment_history;
create policy "Service role only trip_assignment_history" on trip_assignment_history for all using (auth.role() = 'service_role');

notify pgrst, 'reload schema';

commit;
