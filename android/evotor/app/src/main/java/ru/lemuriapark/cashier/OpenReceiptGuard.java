package ru.lemuriapark.cashier;

import org.json.JSONObject;
import ru.evotor.framework.receipt.Receipt;

/** Distinguishes Evotor's empty sale shell from an occupied receipt. Never clears a draft. */
final class OpenReceiptGuard {
    private OpenReceiptGuard() {}

    static String blockingReceiptId(Receipt.Header header, Receipt receipt) {
        String id = header.getUuid();
        if (id == null || id.isEmpty() || receipt == null ||
                !id.equals(receipt.getHeader().getUuid())) {
            throw new IllegalStateException("Не удалось проверить открытый чек Эвотора. Повторите проверку.");
        }
        // Preserve zero-price goods, partial payments and drafts linked to an earlier sale.
        if (!receipt.getPositions().isEmpty() || !receipt.getPayments().isEmpty() ||
                receipt.getDiscount().signum() != 0 || header.getBaseReceiptUuid() != null ||
                receipt.getHeader().getBaseReceiptUuid() != null ||
                hasMetadata(header.getExtra()) || hasMetadata(receipt.getHeader().getExtra())) return id;
        return null;
    }

    private static boolean hasMetadata(String extra) {
        if (extra == null || extra.trim().isEmpty()) return false;
        try { return new JSONObject(extra).length() != 0; }
        catch (Exception unreadable) { return true; }
    }
}
