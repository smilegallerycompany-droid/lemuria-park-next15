package ru.lemuriapark.cashier;

import java.math.BigDecimal;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.Test;
import ru.evotor.framework.component.PaymentPerformer;
import ru.evotor.framework.receipt.Payment;
import ru.evotor.framework.receipt.Position;
import ru.evotor.framework.receipt.Measure;
import ru.evotor.framework.receipt.Receipt;
import static org.junit.Assert.*;

public final class OpenReceiptGuardTest {
    static Receipt.Header header(String id, String extra) {
        return new Receipt.Header(id, null, null, Receipt.Type.SELL, null, null, null,
                extra, null, false, null, null);
    }
    static Receipt receipt(Receipt.Header header, List<Position> positions, Map<Payment, BigDecimal> payments) {
        return new Receipt(header, Collections.singletonList(new Receipt.PrintReceipt(null,
                positions, payments, Collections.emptyMap(), Collections.emptyMap())));
    }
    static Receipt empty(String extra) {
        return receipt(header("empty-sale-shell", extra), Collections.emptyList(), Collections.emptyMap());
    }

    @Test public void zeroRubleEmptyScreenWithHeaderDoesNotOccupyCashier() {
        for (String extra : new String[]{null, "", "  ", "{}"}) {
            Receipt receipt = empty(extra);
            assertNull(OpenReceiptGuard.blockingReceiptId(receipt.getHeader(), receipt));
        }
    }

    @Test public void freeGoodsStillOccupyCashier() {
        Position free = Position.Builder.newInstance("line", "product", "Free item",
                new Measure("шт", 0, 0), BigDecimal.ZERO, BigDecimal.ONE).build();
        Receipt receipt = receipt(header("manual-free-sale", null),
                Collections.singletonList(free), Collections.emptyMap());
        assertEquals("manual-free-sale", OpenReceiptGuard.blockingReceiptId(receipt.getHeader(), receipt));
    }

    @Test public void paymentWithoutVisibleGoodsStillOccupiesCashier() {
        Payment payment = new Payment("payment", BigDecimal.TEN, null,
                new PaymentPerformer(null, "bank", "payment", null, null), null, null, null);
        Receipt receipt = receipt(header("payment-in-progress", null), Collections.emptyList(),
                Collections.singletonMap(payment, BigDecimal.TEN));
        assertEquals("payment-in-progress", OpenReceiptGuard.blockingReceiptId(receipt.getHeader(), receipt));
    }

    @Test public void taggedOrUnreadableEmptyDraftIsPreserved() {
        for (String extra : new String[]{"{\"lemuriaCrmRequestId\":\"job\"}", "{\"otherApp\":true}", "broken"}) {
            Receipt receipt = empty(extra);
            assertEquals("empty-sale-shell", OpenReceiptGuard.blockingReceiptId(receipt.getHeader(), receipt));
        }
    }

    @Test public void missingOrChangingSnapshotCannotPermitAnotherSale() {
        Receipt receipt = empty(null);
        assertThrows(IllegalStateException.class, () -> OpenReceiptGuard.blockingReceiptId(receipt.getHeader(), null));
        assertThrows(IllegalStateException.class, () -> OpenReceiptGuard.blockingReceiptId(header("another", null), receipt));
    }
}
