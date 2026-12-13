export type CashOpType = "OPENING" | "SALE" | "REFUND" | "IN" | "OUT" | "CLOSING" | "ADJUSTMENT";

export type ShiftOperation = {
  id: string;
  type: CashOpType | string;
  amount: number;
  comment: string | null;
  createdAt: string;
  orderId: string | null;
  orderNumber: string | null;
  userName: string;
};

export type ShiftDto = {
  registerShift?: string | null;
  receiptRows?: {
    number: string;
    fd: string;
    status: string;
    total: number;
    cash: number;
    card: number;
    lines: { name: string; quantity: number; amount: number }[];
  }[];
  cardRefunds?: number;
  separateOnline?: number;
  id: string;
  publicId: string;
  status: string;
  openedAt: string;
  closedAt: string | null;
  openingCashAmount: number;
  closingCashAmount: number | null;
  cashSalesAmount: number;
  cardSalesAmount: number;
  onlineSalesAmount: number;
  ordersCount: number;
  ticketsCount: number;
  notes: string | null;
  closeReason: string | null;
  location: { timezone?: string; id: string; name: string; city: string };
  user: { id?: string; name: string; email?: string };
  expectedCashAmount: number;
  currentCashBalance: number;
  salesTotal: number;
  cashIn: number;
  cashOut: number;
  cashRefunds: number;
  adjustmentsAmount: number;
  cashDifferenceAmount: number | null;
  refundsCount: number;
  operations: ShiftOperation[];
};

export type ShiftPayload = {
  shift: ShiftDto | null;
  lastClosed: ShiftDto | null;
};

export type LocationRow = { timezone?: string; id: string; name: string; city: string };

export function rublesToKopecks(raw: string): number {
  if (!/^\d{1,8}([.,]\d{1,2})?$/.test(raw.trim())) return NaN;
  const rub = Number(raw.replace(",", ".").replace(/\s/g, ""));
  if (!Number.isFinite(rub) || rub < 0) return NaN;
  return Math.round(rub * 100);
}

export function formatShiftTime(iso: string, timeZone?: string) {
  return new Date(iso).toLocaleTimeString("ru-RU", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatShiftDateTime(iso: string, timeZone?: string) {
  return new Date(iso).toLocaleString("ru-RU", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function cashOpLabel(type: string) {
  switch (type) {
    case "OPENING":
      return "Открытие";
    case "SALE":
      return "Продажа";
    case "REFUND":
      return "Возврат";
    case "IN":
      return "Внесение";
    case "OUT":
      return "Изъятие";
    case "CLOSING":
      return "Закрытие";
    case "ADJUSTMENT":
      return "Корректировка";
    default:
      return type;
  }
}

export function differenceKind(diff: number): "ok" | "shortage" | "overage" {
  if (diff === 0) return "ok";
  if (diff < 0) return "shortage";
  return "overage";
}
