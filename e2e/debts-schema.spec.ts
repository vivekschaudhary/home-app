import { type BrowserContext, type CDPSession, type Page, expect, test } from "@playwright/test";
import { Client } from "pg";
import { COPY } from "@/app/lib/copy";

// WLT-28-1 — Debts schema, REAL-PATH. Exercises the debts table owner-CRUD RLS
// and the transaction_flags 'debt' type constraint against the prod-like Supabase
// project with a real passkey-authenticated session. Per [per-surface-vertical-test]:
// authenticate as real user → Supabase RLS (debts_select_own / debts_insert_own /
// debts_update_own / debts_delete_own) → no UI yet (gated by DEBT_TRACKER_ENABLED).
//
// AC-8: transaction_flags accepts 'debt'; existing 'subscription'/'followup' untouched.
// AC-9: cross-tenant isolation — owner sees own debt; second tenant sees none.
// AC-10: ON DELETE SET NULL — deleting source flag nulls source_flag_id; debt survives.
// AC-11: authenticated owner-CRUD (INSERT → SELECT → UPDATE → DELETE) via RLS.
//
// Gate: E2E_PASSKEY=1 + SUPABASE_DB_URL pointing at the prod-like Supabase project.
const RUN = process.env.E2E_PASSKEY === "1";
const DB_URL = process.env.SUPABASE_DB_URL;

async function addPasskeyAuthenticator(page: Page, context: BrowserContext): Promise<void> {
  const client: CDPSession = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

async function signUpWithPasskey(page: Page, context: BrowserContext, email: string, password: string): Promise<void> {
  await addPasskeyAuthenticator(page, context);
  await page.goto("/sign-up");
  await page.getByLabel(COPY.signup.emailLabel).fill(email);
  await page.getByLabel(COPY.signup.passwordLabel).fill(password);
  await page.getByRole("button", { name: COPY.signup.cta }).click();
  await expect(page.getByRole("heading", { name: COPY.mfaEnroll.title })).toBeVisible();
  await page.getByRole("button", { name: COPY.mfaEnroll.cta }).click();
  await expect(page).toHaveURL(/\/onboarding\/intent/, { timeout: 15_000 });
}

// Runs a query as an authenticated user within an already-open transaction.
// SET LOCAL + savepoints require a surrounding BEGIN block — callers must call
// db.query("begin") before calling asUser and db.query("commit"/"rollback") after.
async function asUser(client: Client, uid: string, sql: string, params: unknown[] = []) {
  await client.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: uid, role: "authenticated" }),
  ]);
  await client.query("set local role authenticated");
  await client.query("savepoint asuser_sp");
  try {
    const res = await client.query(sql, params);
    await client.query("release savepoint asuser_sp");
    await client.query("reset role");
    return res;
  } catch (e) {
    await client.query("rollback to savepoint asuser_sp");
    await client.query("reset role");
    throw e;
  }
}

test.describe("debts schema — owner-CRUD RLS + flag-type constraint + FK semantics (WLT-28-1)", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL + a real Supabase project to run.");

  // AC-8 + existing-types regression: migration 0022 widens the check constraint to
  // admit 'debt'. This test verifies: (a) 'debt' rows insert without error, (b)
  // pre-existing 'subscription' and 'followup' rows are unaffected, (c) invalid types
  // still fail the constraint.
  test("AC-8: flag_type='debt' accepted; existing subscription/followup rows untouched; invalid type still rejected", async ({
    page,
    context,
  }) => {
    const email = `e2e-debts-schema-ac8+${Date.now()}@example.com`;
    await signUpWithPasskey(page, context, email, "correct horse battery staple");

    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // Plant pre-existing subscription + followup flags (regression baseline).
      await db.query(
        `insert into transaction_flags (user_id, dedup_key, flag_type, source)
         values ($1,'e2e-debt-ac8-sub','subscription','user'),
                ($1,'e2e-debt-ac8-fup','followup','user')`,
        [userId],
      );

      // Insert a 'debt' flag — constraint widened by migration 0022.
      await db.query(
        `insert into transaction_flags (user_id, dedup_key, flag_type, source)
         values ($1,'e2e-debt-ac8-debt','debt','auto')`,
        [userId],
      );

      const flags = await db.query(
        `select flag_type, count(*)::int as n
           from transaction_flags
          where user_id = $1 and dedup_key like 'e2e-debt-ac8-%'
          group by flag_type
          order by flag_type`,
        [userId],
      );
      expect(flags.rows).toEqual([
        { flag_type: "debt", n: 1 },
        { flag_type: "followup", n: 1 },
        { flag_type: "subscription", n: 1 },
      ]);

      // Failure path: invalid type must still be rejected by the check constraint.
      await db.query("begin");
      try {
        await expect(
          db.query(
            `insert into transaction_flags (user_id, dedup_key, flag_type, source)
             values ($1,'e2e-debt-ac8-bad','not_a_valid_type','user')`,
            [userId],
          ),
        ).rejects.toThrow();
      } finally {
        await db.query("rollback");
      }

      // Cleanup — hard delete all AC-8 test rows.
      await db.query(
        "delete from transaction_flags where user_id=$1 and dedup_key like 'e2e-debt-ac8-%'",
        [userId],
      );
      const residue = await db.query(
        "select count(*)::int as n from transaction_flags where user_id=$1 and dedup_key like 'e2e-debt-ac8-%'",
        [userId],
      );
      expect(residue.rows[0].n).toBe(0);
    } finally {
      await db.end();
    }
  });

  // AC-9 — cross-tenant isolation via RLS. debts_select_own enforces auth.uid()=user_id.
  // Verified by: owner reads their debt through the authenticated role; a second signed-up
  // user, authenticated as themselves, sees zero rows for the first user's debt.
  // Also verifies the WITH CHECK on debts_insert_own blocks cross-tenant injection.
  test("AC-9: owner reads own debt through RLS; second authenticated user sees none + cross-tenant insert blocked", async ({
    browser,
    page,
    context,
  }) => {
    const email = `e2e-debts-schema-ac9-u1+${Date.now()}@example.com`;
    const otherEmail = `e2e-debts-schema-ac9-u2+${Date.now()}@example.com`;

    await signUpWithPasskey(page, context, email, "correct horse battery staple");

    const db = new Client({ connectionString: DB_URL });
    let otherContext: BrowserContext | null = null;
    await db.connect();
    let debtId: string | null = null;
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // Service-role insert (bootstrapping; not what the app does in prod, but valid
      // for test setup — the read path below is what exercises the RLS policy).
      const ins = await db.query(
        `insert into debts (user_id, name, principal, annual_rate, term_months, start_date)
         values ($1,'AC-9 Car Loan',18000.00,0.065000,60,'2025-01-01') returning id`,
        [userId],
      );
      debtId = ins.rows[0].id as string;

      // Owner reads through the RLS path — exactly 1 row visible.
      await db.query("begin");
      try {
        const ownerRead = await asUser(db, userId, "select count(*)::int as n from debts where id=$1", [debtId]);
        expect(ownerRead.rows[0].n).toBe(1);
        const ownerDetail = await asUser(db, userId, "select name, principal from debts where id=$1", [debtId]);
        expect(ownerDetail.rows).toEqual([{ name: "AC-9 Car Loan", principal: "18000.00" }]);
      } finally {
        await db.query("rollback");
      }

      // Second user signs up.
      otherContext = await browser.newContext();
      const otherPage = await otherContext.newPage();
      await signUpWithPasskey(otherPage, otherContext, otherEmail, "correct horse battery staple");

      const otherUser = await db.query("select id from auth.users where email = $1", [otherEmail]);
      expect(otherUser.rows).toHaveLength(1);
      const otherUserId = otherUser.rows[0].id as string;

      // Second user's read through RLS — should see zero rows (debts_select_own).
      await db.query("begin");
      try {
        const otherRead = await asUser(db, otherUserId, "select count(*)::int as n from debts where id=$1", [debtId]);
        expect(otherRead.rows[0].n).toBe(0);

        // Failure path: cross-tenant inject — user B tries to insert a row owned by user A.
        // debts_insert_own WITH CHECK (auth.uid() = user_id) must reject this.
        await expect(
          asUser(
            db,
            otherUserId,
            `insert into debts (user_id, name, principal, annual_rate, term_months, start_date)
             values ($1,'Cross-Tenant Inject',500.00,0,12,'2025-06-01')`,
            [userId],
          ),
        ).rejects.toThrow();
      } finally {
        await db.query("rollback");
      }
    } finally {
      // Hard delete the seeded debt so no rows outlive the test.
      if (debtId) {
        await db.query("delete from debts where id=$1", [debtId]);
        const residue = await db.query("select count(*)::int as n from debts where id=$1", [debtId]);
        expect(residue.rows[0].n).toBe(0);
      }
      await otherContext?.close();
      await db.end();
    }
  });

  // AC-10 — ON DELETE SET NULL FK. Deleting the source transaction_flag must null
  // source_flag_id on the debt. The debt record must survive with a NULL FK so a
  // user-accepted debt outlives the auto-detection artifact that spawned it.
  test("AC-10: deleting source transaction_flag nulls source_flag_id; debt record survives", async ({
    page,
    context,
  }) => {
    const email = `e2e-debts-schema-ac10+${Date.now()}@example.com`;
    await signUpWithPasskey(page, context, email, "correct horse battery staple");

    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    let debtId: string | null = null;
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // Insert a 'debt' flag as the detection origin.
      const flagIns = await db.query(
        `insert into transaction_flags (user_id, dedup_key, flag_type, source)
         values ($1,'e2e-debt-ac10-flag','debt','auto') returning id`,
        [userId],
      );
      const flagId = flagIns.rows[0].id as string;

      // Create a debt that references the flag.
      const debtIns = await db.query(
        `insert into debts (user_id, name, principal, annual_rate, term_months, start_date, source_flag_id)
         values ($1,'AC-10 BNPL Affirm',350.00,0,6,'2026-06-01',$2) returning id`,
        [userId, flagId],
      );
      debtId = debtIns.rows[0].id as string;

      // Verify source_flag_id is set before deletion.
      const before = await db.query("select source_flag_id from debts where id=$1", [debtId]);
      expect(before.rows[0].source_flag_id).toBe(flagId);

      // Delete the flag — ON DELETE SET NULL fires.
      await db.query("delete from transaction_flags where id=$1", [flagId]);

      // Debt must survive with source_flag_id = NULL.
      const after = await db.query("select id, source_flag_id from debts where id=$1", [debtId]);
      expect(after.rows).toHaveLength(1);
      expect(after.rows[0].source_flag_id).toBeNull();
    } finally {
      // Hard delete — no residual rows.
      if (debtId) {
        await db.query("delete from debts where id=$1", [debtId]);
        const residue = await db.query("select count(*)::int as n from debts where id=$1", [debtId]);
        expect(residue.rows[0].n).toBe(0);
      }
      await db.end();
    }
  });

  // AC-11 — real auth → owner-CRUD via RLS (INSERT → SELECT → UPDATE → DELETE).
  // This is the per-surface vertical test: the debts table is user-scoped data;
  // every write goes through the same auth.uid()-gated RLS path the app uses.
  // No service-role bypass — the authenticated role is set for every operation.
  test("AC-11: authenticated owner-CRUD (INSERT → SELECT → UPDATE → DELETE) via RLS; no residual rows", async ({
    page,
    context,
  }) => {
    const email = `e2e-debts-schema-ac11+${Date.now()}@example.com`;
    await signUpWithPasskey(page, context, email, "correct horse battery staple");

    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    let debtId: string | null = null;
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // INSERT through RLS (debts_insert_own WITH CHECK must pass for own row).
      await db.query("begin");
      try {
        const ins = await asUser(
          db,
          userId,
          `insert into debts (user_id, name, principal, annual_rate, term_months, start_date)
           values ($1,'AC-11 Personal Loan',8000.00,0.079900,48,'2026-03-01') returning id`,
          [userId],
        );
        debtId = ins.rows[0].id as string;

        // SELECT through RLS (debts_select_own must surface the row).
        const sel = await asUser(db, userId, "select name, principal, annual_rate from debts where id=$1", [debtId]);
        expect(sel.rows).toEqual([{ name: "AC-11 Personal Loan", principal: "8000.00", annual_rate: "0.079900" }]);

        // UPDATE through RLS (debts_update_own USING + WITH CHECK must pass).
        await asUser(db, userId, "update debts set annual_rate = 0.069900 where id=$1", [debtId]);

        // SELECT after update — verify new value visible through the same RLS path.
        const afterUpdate = await asUser(db, userId, "select annual_rate from debts where id=$1", [debtId]);
        expect(afterUpdate.rows[0].annual_rate).toBe("0.069900");

        // DELETE through RLS (debts_delete_own USING must pass).
        await asUser(db, userId, "delete from debts where id=$1", [debtId]);

        await db.query("commit");
        debtId = null; // committed DELETE — no cleanup needed
      } catch (e) {
        await db.query("rollback");
        throw e;
      }

      // Service-role residue check — confirms the row is actually gone, not just
      // invisible through RLS. debtId is null here only if DELETE+commit succeeded.
      const residue = await db.query(
        "select count(*)::int as n from debts where user_id=$1 and name='AC-11 Personal Loan'",
        [userId],
      );
      expect(residue.rows[0].n).toBe(0);
    } finally {
      // Belt-and-suspenders: if the test errored before commit, debtId is still set.
      if (debtId) {
        await db.query("delete from debts where id=$1", [debtId]);
      }
      await db.end();
    }
  });

  // updated_at trigger fires on UPDATE (migration 0023 trigger active in prod-like env).
  // Verifies the trigger is live — not just present in the migration — by doing a real
  // authenticated UPDATE and confirming the updated_at timestamp advances.
  test("updated_at trigger advances on UPDATE through RLS (migration 0023 trigger active)", async ({
    page,
    context,
  }) => {
    const email = `e2e-debts-schema-trigger+${Date.now()}@example.com`;
    await signUpWithPasskey(page, context, email, "correct horse battery staple");

    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    let debtId: string | null = null;
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // Service-role insert to establish created_at / updated_at baseline.
      const ins = await db.query(
        `insert into debts (user_id, name, principal, annual_rate, term_months, start_date)
         values ($1,'Trigger Test Debt',1000.00,0.050000,12,'2026-01-01') returning id, updated_at`,
        [userId],
      );
      debtId = ins.rows[0].id as string;
      const initialUpdatedAt = new Date(ins.rows[0].updated_at as string).getTime();

      // Small pause so the pg clock can advance before the UPDATE.
      await new Promise((r) => setTimeout(r, 50));

      // UPDATE through the authenticated RLS path — trigger must fire.
      await db.query("begin");
      try {
        await asUser(db, userId, "update debts set annual_rate = 0.045000 where id=$1", [debtId]);
        await db.query("commit");
      } catch (e) {
        await db.query("rollback");
        throw e;
      }

      const after = await db.query("select updated_at from debts where id=$1", [debtId]);
      const newUpdatedAt = new Date(after.rows[0].updated_at as string).getTime();
      expect(newUpdatedAt).toBeGreaterThan(initialUpdatedAt);
    } finally {
      if (debtId) {
        await db.query("delete from debts where id=$1", [debtId]);
        const residue = await db.query("select count(*)::int as n from debts where id=$1", [debtId]);
        expect(residue.rows[0].n).toBe(0);
      }
      await db.end();
    }
  });
});
