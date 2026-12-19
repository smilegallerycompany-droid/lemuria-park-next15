package ru.lemuriapark.cashier;

import org.junit.Test;
import static org.junit.Assert.*;

public final class ConnectionRepairTest {
    @Test public void tokenRepairPreservesPendingRequestAcrossRestart() throws Exception {
        android.content.SharedPreferences disk = CheckoutTest.inMemoryPreferences();
        CheckoutJournal journal = new CheckoutJournal(disk);
        String claim = journal.pendingClaim();
        ConnectionRepair.requireSameDestination("https://staging/api", "ADULT=uuid", "bank",
                "https://staging/api", "ADULT=uuid", "bank");
        CheckoutJournal restored = new CheckoutJournal(disk);
        assertTrue(restored.hasPendingClaim());
        assertEquals(claim, restored.pendingClaim());
        assertNull(restored.current());
    }

    @Test public void repairCannotRedirectPendingRequestOrChangeFiscalConfiguration() {
        assertThrows(IllegalStateException.class, () -> ConnectionRepair.requireSameDestination(
                "https://other/api", "ADULT=uuid", "bank", "https://staging/api", "ADULT=uuid", "bank"));
        assertThrows(IllegalStateException.class, () -> ConnectionRepair.requireSameDestination(
                "https://staging/api", "ADULT=another", "bank", "https://staging/api", "ADULT=uuid", "bank"));
        assertThrows(IllegalStateException.class, () -> ConnectionRepair.requireSameDestination(
                "https://staging/api", "ADULT=uuid", "other-bank", "https://staging/api", "ADULT=uuid", "bank"));
    }
}
