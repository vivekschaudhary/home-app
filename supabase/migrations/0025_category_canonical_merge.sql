-- 0025_category_canonical_merge.sql — FIX-2026-09-01: merge the duplicate
-- category rows, then make the duplicate structurally impossible.
--
-- THE BUG. `humanizeCategory` (display) lowercases AND collapses `[_\s]+`, so
-- Plaid's `GENERAL_MERCHANDISE` and a CSV Category column's `General merchandise`
-- RENDER as the same label — while being two distinct rows. 0011's uniqueness is
-- `(user_id, lower(name))`, and `general_merchandise` <> `general merchandise`,
-- so the index never caught them. Result: the picker lists the same category
-- twice (unpickable-by-eye) and spend splits across two budget buckets.
--
-- The seeder produced these at scale: it inserts one row per DISTINCT string on
-- `transactions.category` — Plaid's taxonomy plus arbitrary text from every
-- imported CSV's Category column.
--
-- Expand-only + IDEMPOTENT: re-running merges nothing new (the unique index at
-- the end guarantees at most one row per canonical key thereafter).
--
-- NOT REVERSIBLE without a backup — loser rows are deleted and budgets are
-- repointed. Snapshot before applying. Dry-run query at the bottom of this file.

-- ─── the canonical key, mirrored from TypeScript ─────────────────────────────
-- MUST stay in lockstep with `canonicalCategoryKey` in packages/core/categories.ts
-- (lowercase -> split on [_\s]+ -> drop empties -> join with a single space).
-- It is load-bearing for the unique index below: if the two drift, the app and
-- the database disagree about what counts as a duplicate.
-- IMMUTABLE is required to index on it.
create or replace function category_canonical_key(raw text)
returns text
language sql
immutable
strict
parallel safe
as $$
  select btrim(regexp_replace(lower(raw), '[_\s]+', ' ', 'g'));
$$;

-- ─── pick one survivor per (user, canonical key) ─────────────────────────────
-- Survivor rule (same as readCanonicalCategoryNames in packages/db/categories.ts):
-- the user's OWN spelling wins ('custom'), then the protected system row, then a
-- seeded provider string; ties broken by oldest created_at, then id for full
-- determinism.
create temporary table _category_merge on commit drop as
with ranked as (
  select
    id,
    user_id,
    name,
    category_canonical_key(name) as ckey,
    row_number() over (
      partition by user_id, category_canonical_key(name)
      order by
        case source when 'custom' then 0 when 'system' then 1 else 2 end,
        created_at,
        id
    ) as rn
  from categories
  where category_canonical_key(name) <> ''
)
select
  loser.id        as loser_id,
  loser.name      as loser_name,
  winner.id       as winner_id,
  winner.name     as winner_name,
  loser.user_id   as user_id
from ranked loser
join ranked winner
  on winner.user_id = loser.user_id
 and winner.ckey    = loser.ckey
 and winner.rn      = 1
where loser.rn > 1;

-- ─── repoint the per-transaction assignments ─────────────────────────────────
-- Safe: `unique (user_id, dedup_key)` means at most ONE assignment per
-- transaction, so repointing category_id can never collide.
update transaction_categories tc
   set category_id = m.winner_id
  from _category_merge m
 where tc.category_id = m.loser_id
   and tc.user_id     = m.user_id;

-- ─── repoint the merchant rules ──────────────────────────────────────────────
-- Safe for the same reason: `unique (user_id, merchant_norm)`.
update category_rules cr
   set category_id = m.winner_id
  from _category_merge m
 where cr.category_id = m.loser_id
   and cr.user_id     = m.user_id;

-- ─── fold the budgets ────────────────────────────────────────────────────────
-- `budgets.category` is a TEXT NAME (not an id) with `unique (user_id, category)`,
-- so this is the one step that CAN collide.
--
-- Scope note: we fold EVERY budget row whose canonical key matches a surviving
-- category — not just those whose text equals a loser's name. A budget saved
-- against a raw provider string (e.g. 'GENERAL_MERCHANDISE') would otherwise
-- orphan, because resolveCategory now groups that spend under the survivor's
-- display name and nothing would match the old key.
create temporary table _budget_merge on commit drop as
select
  b.user_id,
  b.category                       as old_category,
  c.name                           as new_category
from budgets b
join categories c
  on c.user_id = b.user_id
 and c.id = (
   -- the surviving category for this budget's canonical key
   select id from categories c2
    where c2.user_id = b.user_id
      and category_canonical_key(c2.name) = category_canonical_key(b.category)
    order by
      case c2.source when 'custom' then 0 when 'system' then 1 else 2 end,
      c2.created_at,
      c2.id
    limit 1
 )
where c.name <> b.category;

-- Collision: the survivor's name ALREADY has a budget. Keep it, drop the loser's.
-- Deliberate choice — a budget is a user-declared CAP, not an additive quantity,
-- so summing two limits would silently raise the user's ceiling.
delete from budgets b
 using _budget_merge m
 where b.user_id  = m.user_id
   and b.category = m.old_category
   and exists (
     select 1 from budgets keep
      where keep.user_id  = m.user_id
        and keep.category = m.new_category
   );

-- No collision: rename onto the survivor's spelling (the limit carries over).
update budgets b
   set category = m.new_category
  from _budget_merge m
 where b.user_id  = m.user_id
   and b.category = m.old_category;

-- ─── drop the losers ─────────────────────────────────────────────────────────
delete from categories c
 using _category_merge m
 where c.id = m.loser_id;

-- ─── prevent recurrence ──────────────────────────────────────────────────────
-- The index 0011 should have had. `lower(name)` stays (it is narrower and still
-- true); this one additionally collapses the separator, which is what the display
-- layer does. A future seed/create that would re-introduce a variant now fails
-- fast at the DB rather than silently doubling the picker.
create unique index if not exists categories_user_canonical_key
  on categories (user_id, category_canonical_key(name));

-- ─── DRY RUN (run this SELECT before applying; it writes nothing) ────────────
-- Which rows would merge, and which budgets would collide:
--
--   with ranked as (
--     select id, user_id, name, source, created_at,
--            category_canonical_key(name) as ckey,
--            row_number() over (partition by user_id, category_canonical_key(name)
--              order by case source when 'custom' then 0 when 'system' then 1 else 2 end,
--                       created_at, id) as rn
--       from categories
--   )
--   select user_id, ckey,
--          max(name) filter (where rn = 1) as survivor,
--          array_agg(name) filter (where rn > 1) as merged_away,
--          count(*) as variants
--     from ranked
--    group by user_id, ckey
--   having count(*) > 1
--    order by variants desc;
