import { databaseNameFromUrl } from "@/lib/config/staging-db-guard";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { ApiError } from "@/lib/api/response";
import { recordAuditLog } from "@/lib/audit";
import { formatTimeInTimezone, todayInTimezone, formatDateInTimezone } from "@/lib/datetime";
import { assertCapacity } from "@/server/domain/availability.domain";
import { generateOrderNumber } from "@/server/domain/order.domain";
import {
  assertIdempotencyPayloadMatches,
  hashIdempotencyPayload,
} from "@/server/domain/idempotency.domain";
import { getSessionAvailability } from "./availability";
import { findTicketTypeByCode, resolveTicketPrice } from "./pricing";
import { issueTicketsForOrder } from "./tickets";
import { recordSaleOnShift } from "./cashier-shifts";

export function manualMode() {
  return (
    process.env.APP_ENV === "staging" &&
    process.env.LEMURIA_MANUAL === "1" &&
    databaseNameFromUrl(process.env.DATABASE_URL) === "lemuria_staging"
  );
}
export function feedPrice() {
  const value = Number(process.env.LEMURIA_FEED_KOPECKS);
  return Number.isSafeInteger(value) && value > 0 && value <= 1000000 ? value : null;
}
const money = z.number().int().min(0).max(100000000);
const count = z.number().int().min(0).max(18);
const number = z.string().min(1).max(80);
const split = { cash: money, card: money };
export const command = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("start"),
      key: z.string().uuid(),
      session: number,
      adult: count,
      child: count,
      reserve: z.boolean(),
      feed: count,
      goods: z
        .object({ name: z.string().trim().min(1).max(80), price: money.positive() })
        .strict()
        .optional(),
      ...split,
    })
    .strict(),
  z.object({ action: z.literal("paid"), number, ...split }).strict(),
  z.object({ action: z.literal("cancel"), number }).strict(),
  z
    .object({
      action: z.literal("receipt"),
      number,
      ...split,
      registerShift: z.string().regex(/^[1-9]\d{0,6}$/),
      earlierAt: z.string().datetime().optional(),
      fd: z.string().regex(/^[1-9]\d{0,9}$/),
      sign: z.string().regex(/^\d{1,10}$/),
    })
    .strict(),
]);
const lines = z.array(z.object({ name: z.string(), quantity: z.number(), amount: z.number() }));
const include = { payments: true } as const;
function conflict(message: string): never {
  throw new ApiError("CONFLICT", message, 409);
}
function view(o: Prisma.OrderGetPayload<{ include: typeof include }>) {
  return {
    number: o.number,
    status: o.status,
    paid: Boolean(o.manualPaidAt),
    fiscal: o.manualFiscalKey?.split(":")[1] ?? null,
    lines: lines.parse(o.manualLines),
    cash: o.payments.find((p) => p.method === "CASH")?.amount ?? 0,
    card: o.payments.find((p) => p.method === "CARD_TERMINAL")?.amount ?? 0,
    total: o.totalAmount,
  };
}

export async function registerOperation(
  userId: string,
  locationIds: string[] | null,
  shiftId: string,
  input?: z.infer<typeof command>,
  key?: string | null,
) {
  if (!manualMode()) throw new ApiError("NOT_FOUND", "Ручной режим отключён", 404);
  const run = () =>
    prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "CashierShift" WHERE id = ${shiftId} FOR UPDATE`;
        const shift = await tx.cashierShift.findFirst({
          where: { id: shiftId, userId, status: "OPEN" },
          include: { location: true },
        });
        if (!shift?.registerShift || (locationIds && !locationIds.includes(shift.locationId)))
          conflict("Сверьте открытую смену и точку");
        const scope = {
          shiftId,
          cashierId: userId,
          source: "CASHIER" as const,
          locationId: shift.locationId,
          manualLines: { not: Prisma.DbNull },
        };
        const pending = await tx.order.findFirst({
          where: { ...scope, status: "AWAITING_PAYMENT" },
          include,
        });
        if (!input) {
          const restored =
            pending ??
            (key
              ? await tx.order.findFirst({ where: { ...scope, idempotencyKey: key }, include })
              : null);
          return restored ? view(restored) : null;
        }
        if (input.action === "start") {
          const old = await tx.order.findUnique({ where: { idempotencyKey: input.key }, include });
          if (old) {
            if (!old.manualLines || old.cashierId !== userId || old.shiftId !== shiftId)
              conflict("Проверьте исходную смену");
            assertIdempotencyPayloadMatches(old.idempotencyPayloadHash, input);
            return view(old);
          }
          if (pending) conflict("В смене есть незавершённый заказ. Обновите страницу для сверки.");
          const location = shift.location;
          const session = await tx.session.findFirst({
            where: { publicId: input.session, locationId: location.id },
          });
          if (!session || location.status !== "ACTIVE")
            conflict("Сеанс другой точки или точка закрыта");
          await tx.$queryRaw`SELECT id FROM "Session" WHERE id = ${session.id} FOR UPDATE`;
          const time = formatTimeInTimezone(session.startsAt, location.timezone);
          const n = input.adult + input.child;
          if (
            formatDateInTimezone(session.startsAt, location.timezone) !==
            todayInTimezone(location.timezone, new Date())
          )
            conflict("Выберите сегодняшний сеанс");
          if (n) {
            if (
              !["OPEN", "SCHEDULED"].includes(session.status) ||
              session.startsAt.getTime() <= Date.now() ||
              (location.slug === "saratov" &&
                session.status !== "OPEN" &&
                ["13:00", "17:00"].includes(time))
            )
              conflict("Сеанс уже начался или закрыт");
            const seats = await getSessionAvailability(tx, session.id);
            const extra =
              input.reserve && location.slug === "saratov" && seats.capacity === 15 ? 3 : 0;
            assertCapacity(
              { ...seats, available: Math.max(0, seats.capacity + extra - seats.booked) },
              n,
            );
          }
          const items = [];
          const receipt: z.infer<typeof lines> = [];
          for (const [code, quantity] of [
            ["ADULT", input.adult],
            ["CHILD", input.child],
          ] as const) {
            if (!quantity) continue;
            const type = await findTicketTypeByCode(tx, code);
            const price = await resolveTicketPrice(tx, {
              locationId: location.id,
              ticketTypeId: type.id,
              timezone: location.timezone,
              atDate: session.startsAt,
            });
            const subtotalAmount = price.unitPriceAmount * quantity;
            items.push({
              ticketTypeId: type.id,
              ticketTypeName: type.name,
              quantity,
              unitPriceAmount: price.unitPriceAmount,
              subtotalAmount,
            });
            receipt.push({
              name: type.name + " · " + time + " · " + location.visitDurationMinutes + " мин",
              quantity,
              amount: subtotalAmount,
            });
          }
          if (input.feed) {
            const price = feedPrice();
            if (!price) conflict("Не настроена цена корма");
            receipt.push({ name: "Корм", quantity: input.feed, amount: input.feed * price });
          }
          if (input.goods)
            receipt.push({
              name: "Балабас · " + input.goods.name,
              quantity: 1,
              amount: input.goods.price,
            });
          const totalAmount = receipt.reduce((a, b) => a + b.amount, 0);
          if (!totalAmount || input.cash + input.card !== totalAmount)
            conflict("Суммы не совпадают. Проверьте цены и разбивку.");
          const payments = [];
          for (const [method, amount] of [
            ["CASH", input.cash],
            ["CARD_TERMINAL", input.card],
          ] as const)
            if (amount)
              payments.push({
                method,
                amount,
                cashierId: userId,
                provider: "MANUAL",
                status: "PENDING" as const,
              });
          const order = await tx.order.create({
            data: {
              sessionId: session.id,
              locationId: location.id,
              shiftId,
              cashierId: userId,
              number: generateOrderNumber(),
              source: "CASHIER",
              status: "AWAITING_PAYMENT",
              customerName: "Гость кассы",
              customerEmail: "guest@example.invalid",
              customerPhone: "+70000000000",
              totalAmount,
              idempotencyKey: input.key,
              idempotencyPayloadHash: hashIdempotencyPayload(input),
              manualLines: receipt,
              items: { create: items },
              payments: { create: payments },
            },
            include,
          });
          return view(order);
        }
        const o = await tx.order.findFirst({
          where: { ...scope, number: input.number },
          include: { payments: true, items: true },
        });
        if (!o) conflict("Заказ не найден в этой смене");
        const current = view(o);
        if (input.action === "cancel") {
          if (o.manualPaidAt || o.status !== "AWAITING_PAYMENT")
            conflict("Отменить нельзя. Нужна сверка.");
          await tx.payment.updateMany({ where: { orderId: o.id }, data: { status: "FAILED" } });
          return view(
            await tx.order.update({ where: { id: o.id }, data: { status: "CANCELLED" }, include }),
          );
        }
        if (
          current.cash !== input.cash ||
          current.card !== input.card ||
          input.cash + input.card !== o.totalAmount
        )
          conflict("Разбивка не совпадает с заказом");
        if (input.action === "paid") {
          if (o.manualPaidAt) return current;
          if (o.status !== "AWAITING_PAYMENT") conflict("Заказ отменён");
          await recordAuditLog(tx, {
            actorId: userId,
            action: "MANUAL_PAYMENT_OBSERVED",
            entityType: "Order",
            entityId: o.id,
          });
          return view(
            await tx.order.update({
              where: { id: o.id },
              data: { manualPaidAt: new Date() },
              include,
            }),
          );
        }
        const [serial, register] = shift.registerShift.split(":");
        if (input.registerShift !== register) conflict("Номер смены на чеке не совпадает");
        if (input.earlierAt) {
          const when = new Date(input.earlierAt);
          if (when > new Date() || when.getTime() < shift.openedAt.getTime() - 86400000)
            conflict("Проверьте время раннего чека");
        }
        const fiscalKey = serial + ":" + input.fd;
        if (o.manualFiscalKey) {
          if (o.manualFiscalKey !== fiscalKey || o.manualFiscalSign !== input.sign)
            conflict("У заказа уже есть другой чек");
          return current;
        }
        if (o.status !== "AWAITING_PAYMENT" || !o.manualPaidAt)
          conflict("Сначала сверьте оплату с терминалом");
        if (
          (await tx.order.findUnique({ where: { manualFiscalKey: fiscalKey } })) ||
          (await tx.evotorCheckout.findUnique({ where: { fiscalKey } }))
        )
          conflict("Чек уже учтён. Сверьте номер заказа.");
        const paid = await tx.order.update({
          where: { id: o.id },
          data: { status: "PAID", manualFiscalKey: fiscalKey, manualFiscalSign: input.sign },
          include,
        });
        await tx.payment.updateMany({
          where: { orderId: o.id, status: "PENDING" },
          data: { status: "SUCCEEDED" },
        });
        await recordSaleOnShift(tx, {
          shiftId,
          userId,
          orderId: o.id,
          amount: input.cash || input.card,
          paymentMethod: input.cash ? "CASH" : "CARD_TERMINAL",
          ticketsCount: o.items.reduce((a, b) => a + b.quantity, 0),
        });
        if (input.cash && input.card)
          await tx.cashierShift.update({
            where: { id: shiftId },
            data: { cardSalesAmount: { increment: input.card } },
          });
        if (o.items.length) await issueTicketsForOrder(o.id, tx);
        await recordAuditLog(tx, {
          actorId: userId,
          action: "MANUAL_RECEIPT_MATCHED",
          entityType: "Order",
          entityId: o.id,
          metadata: {
            shiftId,
            fd: input.fd,
            issuedAt: input.earlierAt ?? null,
            early: !!input.earlierAt && new Date(input.earlierAt) < shift.openedAt,
          },
        });
        return view(paid);
      },
      { isolationLevel: "Serializable" },
    );
  for (let i = 0; ; i++) {
    try {
      return await run();
    } catch (e) {
      if (
        i < 3 &&
        e instanceof Prisma.PrismaClientKnownRequestError &&
        (["P2034", "P2002"].includes(e.code) || (e.code === "P2010" && e.meta?.code === "40001"))
      )
        continue;
      throw e;
    }
  }
}
