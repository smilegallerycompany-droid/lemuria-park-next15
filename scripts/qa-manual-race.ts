import { initiateRefund } from "@/server/services/refunds";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { registerOperation, manualMode } from "@/server/services/manual-register";
import { createReservation } from "@/server/services/reservations";
import { getSessionAvailability } from "@/server/services/availability";
import { closeCashierShift, openCashierShift } from "@/server/services/cashier-shifts";
import { todayInTimezone } from "@/lib/datetime";
import { DomainError } from "@/server/domain/errors";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1");
  assert(manualMode());
  const location = await prisma.location.findUniqueOrThrow({ where: { slug: "saratov" } });
  assert.equal(location.address, "TEST");
  const locationId = location.id;
  const date = todayInTimezone("Europe/Saratov");
  const startsAt = new Date(date + "T19:30:00+04:00");
  assert(+startsAt > Date.now(), "Run before 19:30 Saratov");
  const session = await prisma.session.findFirstOrThrow({ where: { locationId, startsAt } });
  const user = await prisma.user.create({
    data: {
      email: randomUUID() + "@example.invalid",
      name: "QA race",
      role: "CASHIER",
      passwordHash: "disabled",
      locations: { create: { locationId } },
    },
  });
  const serial = String(Date.now()) + "987";
  const early = {
    action: "receipt" as const,
    registerShift: "123",
    fd: "21",
    sign: "98899",
    cash: 30000,
    card: 0,
    issued: new Date(Date.now() - 60000),
  };
  const shift = await openCashierShift({
    userId: user.id,
    locationId,
    registerShift: serial + ":123",
    openingCashAmount: 0,
  });
  assert(early.issued < shift.openedAt);
  const run = (input: Parameters<typeof registerOperation>[3]) =>
    registerOperation(user.id, [locationId], shift.id, input);
  const start = {
    action: "start" as const,
    key: randomUUID(),
    session: session.publicId,
    adult: 0,
    child: 0,
    feed: 1,
    reserve: false,
    cash: 30000,
    card: 0,
  };
  const [one, two] = await Promise.all([run(start), run(start)]);
  assert(one && two);
  assert.equal(one.number, two.number);
  const number = one.number;
  await run({ action: "paid", number, cash: 30000, card: 0 });
  const { issued, ...receipt } = early;
  await Promise.all([
    run({ ...receipt, number, earlierAt: issued.toISOString() }),
    run({ ...receipt, number, earlierAt: issued.toISOString() }),
  ]);
  assert.equal(
    await prisma.auditLog.count({
      where: {
        action: "MANUAL_RECEIPT_MATCHED",
        metadata: { path: ["issuedAt"], equals: issued.toISOString() },
      },
    }),
    1,
  );
  const ledger = await prisma.cashierShift.findUniqueOrThrow({ where: { id: shift.id } });
  assert.equal(ledger.ordersCount, 1);
  assert.equal(ledger.cashSalesAmount, 30000);
  console.log("Earlier FD manually matched by shift", number, "once", ledger.cashSalesAmount);
  const online = (quantity: number) =>
    createReservation({
      sessionPublicId: session.publicId,
      items: [{ ticketTypeCode: "ADULT", quantity }],
    });
  const cashier = (adult: number, reserve: boolean) =>
    run({ ...start, key: randomUUID(), adult, feed: 0, cash: adult * 110000, reserve });
  await online(14);
  const result = await Promise.allSettled([online(1), cashier(1, false)]);
  const failures = result.filter((r) => r.status === "rejected");
  assert.equal(failures.length, 1);
  assert(
    failures[0].reason instanceof DomainError && failures[0].reason.code === "SESSION_SOLD_OUT",
    String(failures[0].reason),
  );
  assert.equal((await getSessionAvailability(prisma, session.id)).booked, 15);
  console.log(
    "Last seat",
    result.map((r) => r.status),
    "booked 15",
  );
  const sale = result[1];
  if (sale.status === "fulfilled" && sale.value) {
    await run({ action: "cancel", number: sale.value.number });
    await online(1);
  }
  await assert.rejects(online(1), /нет свободных мест/);
  await assert.rejects(cashier(4, true), /Недостаточно/);
  const extra = await cashier(3, true);
  assert(extra);
  assert.equal((await getSessionAvailability(prisma, session.id)).booked, 18);
  await assert.rejects(online(1), /нет свободных мест/);
  console.log("18 booked; site still blocked; +4 rejected");
  await run({ action: "cancel", number: extra.number });
  const mixed = await run({ ...start, key: randomUUID(), cash: 10000, card: 20000 });
  assert(mixed);
  await run({ action: "paid", number: mixed.number, cash: 10000, card: 20000 });
  await assert.rejects(
    run({ ...receipt, number: mixed.number, cash: 10000, card: 20000 }),
    /уже учтён/,
  );
  await run({ ...receipt, number: mixed.number, fd: "22", cash: 10000, card: 20000 });
  const actor = await prisma.user.findFirstOrThrow({
    where: { role: "DIRECTOR", locations: { some: { locationId } } },
  });
  const refund = {
    orderNumber: mixed.number,
    actorId: actor.id,
    actorRole: "DIRECTOR" as const,
    reason: "QA",
    idempotencyKey: randomUUID(),
  };
  await initiateRefund(refund);
  await initiateRefund(refund);
  const rows = await prisma.refund.findMany({ where: { order: { number: mixed.number } } });
  assert.deepEqual(rows.map((x) => x.amount).sort(), [10000, 20000]);
  console.log("Mixed refund repeated: one cash and one card reversal");
  const closed = await closeCashierShift({
    userId: user.id,
    shiftId: shift.id,
    closingCashAmount: 30000,
  });
  assert.equal(closed.report.cashDifferenceAmount, 0);
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
