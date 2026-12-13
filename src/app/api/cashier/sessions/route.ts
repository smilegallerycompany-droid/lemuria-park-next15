import { manualMode } from "@/server/services/manual-register";
import { apiSuccess, handleApiError, ApiError } from "@/lib/api/response";
import { requireCashier } from "@/server/auth/cashier-session";
import { assertLocationAccess, locationIdsForActor } from "@/server/auth/location-access";
import { listCashierSessionsForToday } from "@/server/services/cashier-workspace";

export async function GET(req: Request) {
  try {
    const user = await requireCashier();
    const url = new URL(req.url);
    const requested = url.searchParams.get("locationId");
    if (requested) {
      assertLocationAccess(user, requested);
    }
    const scope = locationIdsForActor(user);
    if (scope && scope.length > 1 && !requested)
      throw new ApiError("VALIDATION_ERROR", "Выберите локацию", 400);
    const locationId = requested ?? (scope && scope.length === 1 ? scope[0] : undefined);
    if (scope && !requested && scope.length === 0) {
      return apiSuccess({
        location: { city: "", venue: "", timezone: "Europe/Moscow" },
        date: "",
        ticketTypes: [],
        sessions: [],
      });
    }
    const data = await listCashierSessionsForToday(locationId);
    if (manualMode())
      data.sessions = data.sessions.filter(
        (s) => Date.parse(s.startsAt) > Date.now() && (s.remaining > 0 || s.reserveRemaining > 0),
      );
    return apiSuccess(data);
  } catch (error) {
    return handleApiError(error);
  }
}
