import { apiSuccess, handleApiError, ApiError } from "@/lib/api/response";
import { requireCashier } from "@/server/auth/cashier-session";
import { locationIdsForActor } from "@/server/auth/location-access";
import { command, registerOperation } from "@/server/services/manual-register";
async function processRequest(req: Request) {
  try {
    const user = await requireCashier();
    const shift = new URL(req.url).searchParams.get("shift");
    if (!shift) throw new ApiError("VALIDATION_ERROR", "Укажите смену", 400);
    const input =
      req.method === "POST" ? command.parse(await req.json().catch(() => null)) : undefined;
    const response = apiSuccess({
      order: await registerOperation(
        user.id,
        locationIdsForActor(user),
        shift,
        input,
        new URL(req.url).searchParams.get("key"),
      ),
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (e) {
    return handleApiError(e);
  }
}
export { processRequest as GET, processRequest as POST };
