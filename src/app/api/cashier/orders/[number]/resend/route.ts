import { apiSuccess, ApiError, handleApiError } from "@/lib/api/response";
import { requireCashier } from "@/server/auth/cashier-session";
import { canAccessLocation } from "@/server/auth/location-access";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { prisma } from "@/lib/db/prisma";
import { queueTicketEmail } from "@/server/services/ticket-delivery";

export async function POST(_req: Request, context: { params: Promise<{ number: string }> }) {
  try {
    const user = await requireCashier();
    const { number } = await context.params;
    const o = await prisma.order.findUnique({
      where: { number },
      select: {
        id: true,
        source: true,
        status: true,
        session: { select: { locationId: true } },
        tickets: { select: { id: true }, take: 1 },
      },
    });
    if (!o || o.source !== "ONLINE" || !canAccessLocation(user, o.session.locationId))
      throw new ApiError("NOT_FOUND", "Онлайн-заказ не найден", 404);
    if (o.status !== "PAID" || !o.tickets.length)
      throw new ApiError(
        "CONFLICT",
        "Сначала сверьте оплату и выпуск билета с администратором.",
        409,
      );
    if (!consumeRateLimit("resend:" + o.id, { limit: 2, windowMs: 60000 }).allowed)
      throw new ApiError("RATE_LIMITED", "Проверьте почту и повторите через минуту", 429);
    return apiSuccess(await queueTicketEmail({ orderId: o.id, actorId: user.id }));
  } catch (error) {
    return handleApiError(error);
  }
}
