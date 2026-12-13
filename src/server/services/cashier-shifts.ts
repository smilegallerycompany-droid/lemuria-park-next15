import { prisma, type DbClient } from "@/lib/db/prisma";
import { recordAuditLog } from "@/lib/audit";
import { DomainError } from "@/server/domain/errors";
import {
  cashDifferenceKopecks,
  currentCashBalanceKopecks,
  expectedCashKopecks,
} from "@/server/domain/shift.domain";
import type { CashOperationType, PaymentMethod } from "@prisma/client";

export async function getOpenShiftForCashier(db: DbClient, userId: string, locationId?: string) {
  return db.cashierShift.findFirst({
    where: {
      userId,
      status: "OPEN",
      ...(locationId ? { locationId } : {}),
    },
    include: {
      location: { select: { id: true, name: true, city: true } },
      user: { select: { id: true, name: true, email: true } },
    },
    orderBy: { openedAt: "desc" },
  });
}

export async function requireOpenShift(db: DbClient, userId: string, locationId: string) {
  const shift = await getOpenShiftForCashier(db, userId, locationId);
  if (!shift) {
    throw new DomainError("SHIFT_NOT_OPEN", "Откройте смену перед продажей");
  }
  return shift;
}

export async function openCashierShift(params: {
  userId: string;
  locationId: string;
  registerShift?: string;
  openingCashAmount: number;
  notes?: string | null;
  ip?: string | null;
  ua?: string | null;
}) {
  const existing = await getOpenShiftForCashier(prisma, params.userId, params.locationId);
  if (existing) {
    throw new DomainError("SHIFT_ALREADY_OPEN", "Уже есть открытая смена в этой локации");
  }

  // Also block second OPEN shift for same cashier at any location.
  const anyOpen = await getOpenShiftForCashier(prisma, params.userId);
  if (anyOpen) {
    throw new DomainError("SHIFT_ALREADY_OPEN", "Уже есть открытая смена");
  }

  const shift = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${params.userId} FOR UPDATE`;
    if (await getOpenShiftForCashier(tx, params.userId))
      throw new DomainError("SHIFT_ALREADY_OPEN", "Обновите страницу для восстановления смены");
    if (
      params.registerShift &&
      (await tx.cashierShift.findUnique({ where: { registerShift: params.registerShift } }))
    )
      throw new DomainError(
        "SHIFT_ALREADY_OPEN",
        "Смена устройства уже привязана. Проверьте номер и кассира.",
      );
    const created = await tx.cashierShift.create({
      data: {
        userId: params.userId,
        locationId: params.locationId,
        registerShift: params.registerShift,
        openingCashAmount: params.openingCashAmount,
        notes: params.notes ?? null,
        status: "OPEN",
      },
      include: {
        location: { select: { id: true, name: true, city: true } },
        user: { select: { id: true, name: true, email: true } },
      },
    });

    await tx.cashOperation.create({
      data: {
        shiftId: created.id,
        userId: params.userId,
        type: "OPENING",
        amount: params.openingCashAmount,
        comment: params.notes ?? "Открытие смены",
      },
    });

    await recordAuditLog(tx, {
      actorId: params.userId,
      action: "SHIFT_OPEN",
      entityType: "CashierShift",
      entityId: created.id,
      after: {
        locationId: created.locationId,
        openingCashAmount: created.openingCashAmount,
      },
      ipAddress: params.ip,
      userAgent: params.ua,
    });

    return created;
  });

  return shift;
}

export async function addCashOperation(params: {
  userId: string;
  type: Extract<CashOperationType, "IN" | "OUT" | "ADJUSTMENT">;
  amount: number;
  comment: string;
  ip?: string | null;
  ua?: string | null;
}) {
  if (params.amount <= 0) {
    throw new DomainError("REFUND_AMOUNT_INVALID", "Сумма должна быть больше 0");
  }
  if (!params.comment.trim()) {
    throw new DomainError("FORBIDDEN", "Комментарий обязателен");
  }

  const shift = await getOpenShiftForCashier(prisma, params.userId);
  if (!shift) throw new DomainError("SHIFT_NOT_OPEN", "Нет открытой смены");

  let adminCashOverride = false;
  if (params.type === "OUT") {
    const summary = await computeShiftCashSummary(shift.id);
    if (params.amount > summary.currentCashBalance) {
      const actor = await prisma.user.findUnique({
        where: { id: params.userId },
        select: { role: true },
      });
      adminCashOverride = actor?.role === "ADMIN" || actor?.role === "OWNER";
      if (!adminCashOverride) {
        throw new DomainError(
          "INSUFFICIENT_CASH_BALANCE",
          "Нельзя изъять больше, чем сейчас в кассе",
          { currentCashBalance: summary.currentCashBalance, amount: params.amount },
        );
      }
    }
  }

  const op = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CashierShift" WHERE id = ${shift.id} FOR UPDATE`;
    const current = await computeShiftCashSummary(shift.id, tx);
    if (current.shift.status !== "OPEN") throw new DomainError("SHIFT_NOT_OPEN", "Смена закрыта");
    if (params.type === "OUT" && !adminCashOverride && params.amount > current.currentCashBalance)
      throw new DomainError("INSUFFICIENT_CASH_BALANCE", "Обновите остаток наличных");
    const row = await tx.cashOperation.create({
      data: {
        shiftId: shift.id,
        userId: params.userId,
        type: params.type,
        amount: params.amount,
        comment: params.comment.trim(),
      },
    });

    await recordAuditLog(tx, {
      actorId: params.userId,
      action: `CASH_${params.type}`,
      entityType: "CashOperation",
      entityId: row.id,
      metadata: {
        shiftId: shift.id,
        amount: params.amount,
        comment: params.comment,
        ...(adminCashOverride ? { adminOverride: true } : {}),
      },
      ipAddress: params.ip,
      userAgent: params.ua,
    });

    return row;
  });

  const after = await computeShiftCashSummary(shift.id);
  return { operation: op, shiftId: shift.id, currentCashBalance: after.currentCashBalance };
}

export async function recordSaleOnShift(
  db: DbClient,
  params: {
    shiftId: string;
    orderId: string;
    userId: string;
    paymentMethod: PaymentMethod;
    amount: number;
    ticketsCount: number;
  },
) {
  const salesField =
    params.paymentMethod === "CASH"
      ? "cashSalesAmount"
      : params.paymentMethod === "CARD_TERMINAL"
        ? "cardSalesAmount"
        : "onlineSalesAmount";

  await db.cashierShift.update({
    where: { id: params.shiftId },
    data: {
      [salesField]: { increment: params.amount },
      ordersCount: { increment: 1 },
      ticketsCount: { increment: params.ticketsCount },
    },
  });

  if (params.paymentMethod === "CASH") {
    await db.cashOperation.create({
      data: {
        shiftId: params.shiftId,
        userId: params.userId,
        type: "SALE",
        amount: params.amount,
        orderId: params.orderId,
        comment: "Продажа наличными",
      },
    });
  }
}

export async function computeShiftCashSummary(shiftId: string, db: DbClient = prisma) {
  const shift = await db.cashierShift.findUniqueOrThrow({
    where: { id: shiftId },
    include: {
      location: { select: { id: true, name: true, city: true, timezone: true } },
      user: { select: { id: true, name: true, email: true } },
      cashOperations: {
        orderBy: { createdAt: "desc" },
        include: {
          user: { select: { name: true } },
          order: { select: { number: true } },
        },
      },
      orders: {
        include: {
          refunds: { where: { status: { in: ["COMPLETED", "SUCCEEDED"] } } },
          payments: true,
        },
      },
    },
  });

  const cashIn = shift.cashOperations
    .filter((o) => o.type === "IN")
    .reduce((s, o) => s + o.amount, 0);
  const cashOut = shift.cashOperations
    .filter((o) => o.type === "OUT")
    .reduce((s, o) => s + o.amount, 0);
  const adjustmentsAmount = shift.cashOperations
    .filter((o) => o.type === "ADJUSTMENT")
    .reduce((s, o) => s + o.amount, 0);

  // A full refund changes Payment.status to REFUNDED. Use the original tender.
  const refundsByMethod = (method: PaymentMethod) =>
    shift.orders.reduce(
      (sum, order) =>
        sum +
        order.refunds.reduce((r, ref) => {
          const tender =
            order.payments.find((p) => p.id === ref.paymentId) ??
            (order.payments.length === 1 ? order.payments[0] : null);
          return r + (tender?.method === method ? ref.amount : 0);
        }, 0),
      0,
    );
  const cashRefunds = refundsByMethod("CASH");
  const cardRefunds = refundsByMethod("CARD_TERMINAL");
  const separateOnline = await db.payment.aggregate({
    where: {
      method: "CARD_ONLINE",
      status: "SUCCEEDED",
      updatedAt: { gte: shift.openedAt, lt: shift.closedAt ?? new Date() },
      order: { source: "ONLINE", locationId: shift.locationId },
    },
    _sum: { amount: true },
  });
  const receiptRows = shift.orders
    .filter((o) => o.manualFiscalKey)
    .map((o) => ({
      number: o.number,
      fd: o.manualFiscalKey!.split(":")[1],
      status: o.status,
      lines: o.manualLines,
      total: o.totalAmount,
      cash: o.payments.find((p) => p.method === "CASH")?.amount ?? 0,
      card: o.payments.find((p) => p.method === "CARD_TERMINAL")?.amount ?? 0,
    }));

  const ledger = {
    openingCashAmount: shift.openingCashAmount,
    cashSalesAmount: shift.cashSalesAmount,
    cashRefundsAmount: cashRefunds,
    cashInAmount: cashIn,
    cashOutAmount: cashOut,
    adjustmentsAmount,
  };
  const expected = expectedCashKopecks(ledger);
  const currentCashBalance = currentCashBalanceKopecks(ledger);
  const salesTotal = shift.cashSalesAmount + shift.cardSalesAmount - cashRefunds - cardRefunds;

  return {
    shift,
    cashIn,
    cashOut,
    receiptRows,
    cardRefunds,
    separateOnline: separateOnline._sum.amount ?? 0,
    cashRefunds,
    adjustmentsAmount,
    expectedCashAmount: expected,
    currentCashBalance,
    salesTotal,
    refundsCount: shift.orders.reduce((n, o) => n + o.refunds.length, 0),
  };
}

export function serializeShiftOperations(
  ops: Array<{
    id: string;
    type: string;
    amount: number;
    comment: string | null;
    createdAt: Date;
    orderId: string | null;
    user: { name: string };
    order: { number: string } | null;
  }>,
) {
  return ops.map((op) => ({
    id: op.id,
    type: op.type,
    amount: op.amount,
    comment: op.comment,
    createdAt: op.createdAt,
    orderId: op.orderId,
    orderNumber: op.order?.number ?? null,
    userName: op.user.name,
  }));
}

export function serializeOpenShiftDto(
  summary: Awaited<ReturnType<typeof computeShiftCashSummary>>,
) {
  const { shift } = summary;
  return {
    registerShift: shift.registerShift,
    receiptRows: summary.receiptRows,
    cardRefunds: summary.cardRefunds,
    separateOnline: summary.separateOnline,
    id: shift.id,
    publicId: shift.publicId,
    status: shift.status,
    openedAt: shift.openedAt,
    closedAt: shift.closedAt,
    openingCashAmount: shift.openingCashAmount,
    closingCashAmount: shift.closingCashAmount,
    cashSalesAmount: shift.cashSalesAmount,
    cardSalesAmount: shift.cardSalesAmount,
    onlineSalesAmount: shift.onlineSalesAmount,
    ordersCount: shift.ordersCount,
    ticketsCount: shift.ticketsCount,
    notes: shift.notes,
    closeReason: shift.closeReason,
    location: shift.location,
    user: shift.user,
    expectedCashAmount: summary.expectedCashAmount,
    currentCashBalance: summary.currentCashBalance,
    salesTotal: summary.salesTotal,
    cashIn: summary.cashIn,
    cashOut: summary.cashOut,
    cashRefunds: summary.cashRefunds,
    adjustmentsAmount: summary.adjustmentsAmount,
    cashDifferenceAmount: shift.cashDifferenceAmount,
    refundsCount: summary.refundsCount,
    operations: serializeShiftOperations(shift.cashOperations),
  };
}

export async function getLastClosedShiftForCashier(userId: string) {
  const closed = await prisma.cashierShift.findFirst({
    where: { userId, status: { in: ["CLOSED", "FORCE_CLOSED"] } },
    orderBy: { closedAt: "desc" },
    select: { id: true },
  });
  if (!closed) return null;
  const summary = await computeShiftCashSummary(closed.id);
  return serializeOpenShiftDto(summary);
}

export async function closeCashierShift(params: {
  userId: string;
  shiftId: string;
  closingCashAmount: number;
  notes?: string | null;
  force?: boolean;
  actorId?: string;
  reason?: string | null;
  ip?: string | null;
  ua?: string | null;
}) {
  const summary = await computeShiftCashSummary(params.shiftId);
  const shift = summary.shift;

  if (shift.status !== "OPEN") {
    throw new DomainError("SHIFT_ALREADY_CLOSED", "Смена уже закрыта");
  }
  if (!params.force && shift.userId !== params.userId) {
    throw new DomainError("FORBIDDEN", "Можно закрыть только свою смену");
  }

  const diff = cashDifferenceKopecks(params.closingCashAmount, summary.expectedCashAmount);
  if (diff !== 0 && !params.notes?.trim() && !params.reason?.trim()) {
    throw new DomainError("FORBIDDEN", "При расхождении нужен комментарий");
  }

  const closed = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CashierShift" WHERE id = ${shift.id} FOR UPDATE`;
    const waiting = await tx.order.count({
      where: { shiftId: shift.id, status: "AWAITING_PAYMENT" },
    });
    if (waiting)
      throw new DomainError(
        "INVALID_STATUS_TRANSITION",
        "Есть заказ без подтверждения. Сверьте оплату и чек во вкладке «Продажа».",
      );
    const latest = await computeShiftCashSummary(shift.id, tx);
    if (
      latest.expectedCashAmount !== summary.expectedCashAmount ||
      latest.salesTotal !== summary.salesTotal ||
      latest.shift.status !== "OPEN"
    )
      throw new DomainError("INVALID_STATUS_TRANSITION", "Итоги изменились. Обновите смену.");
    const pending = await tx.evotorCheckout.count({
      where: { order: { shiftId: shift.id }, state: { in: ["QUEUED", "CLAIMED"] } },
    });
    if (pending)
      throw new DomainError(
        "INVALID_STATUS_TRANSITION",
        "Дождитесь результата оплаты на Эвоторе перед закрытием смены",
      );
    const current = await tx.cashierShift.findUniqueOrThrow({ where: { id: shift.id } });
    if (current.updatedAt.getTime() !== shift.updatedAt.getTime()) {
      throw new DomainError(
        "INVALID_STATUS_TRANSITION",
        "Данные смены изменились. Обновите расчёт перед закрытием",
      );
    }
    const updated = await tx.cashierShift.update({
      where: { id: shift.id },
      data: {
        status: params.force ? "FORCE_CLOSED" : "CLOSED",
        closedAt: new Date(),
        closingCashAmount: params.closingCashAmount,
        expectedCashAmount: summary.expectedCashAmount,
        cashDifferenceAmount: diff,
        cashRefundsAmount: summary.cashRefunds,
        notes: params.notes ?? shift.notes,
        closeReason: params.reason ?? null,
      },
      include: {
        location: { select: { id: true, name: true, city: true } },
        user: { select: { id: true, name: true, email: true } },
      },
    });

    await tx.cashOperation.create({
      data: {
        shiftId: shift.id,
        userId: params.actorId ?? params.userId,
        type: "CLOSING",
        amount: params.closingCashAmount,
        comment: params.notes ?? params.reason ?? "Закрытие смены",
      },
    });

    await recordAuditLog(tx, {
      actorId: params.actorId ?? params.userId,
      action: params.force ? "SHIFT_FORCE_CLOSE" : "SHIFT_CLOSE",
      entityType: "CashierShift",
      entityId: shift.id,
      after: {
        closingCashAmount: params.closingCashAmount,
        expectedCashAmount: summary.expectedCashAmount,
        cashDifferenceAmount: diff,
        reason: params.reason,
      },
      ipAddress: params.ip,
      userAgent: params.ua,
    });

    return updated;
  });

  const after = await computeShiftCashSummary(shift.id);
  return {
    shift: closed,
    report: serializeOpenShiftDto(after),
    summary: {
      cashIn: after.cashIn,
      cashOut: after.cashOut,
      cashRefunds: after.cashRefunds,
      expectedCashAmount: after.expectedCashAmount,
      currentCashBalance: after.currentCashBalance,
      cashDifferenceAmount: diff,
      closingCashAmount: params.closingCashAmount,
      refundsCount: after.refundsCount,
    },
  };
}
