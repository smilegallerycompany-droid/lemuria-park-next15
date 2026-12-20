package ru.lemuriapark.cashier;

import android.content.SharedPreferences;
import java.lang.reflect.Proxy;
import org.junit.Test;
import static org.junit.Assert.*;

public final class ConnectionSettingsTest {
    @Test public void keyIdentifierMatchesServerObserverWithoutRevealingCredential() {
        String secret = "0".repeat(48);
        assertEquals("f9a2ba511957", ConnectionSettings.keyId(secret));
        assertEquals("не задан", ConnectionSettings.keyId(""));
        assertFalse(ConnectionSettings.keyId(secret).contains(secret));
    }

    @Test public void blankRepairCannotSilentlyKeepPreviousCredential() {
        String old = "old-token-".repeat(6);
        assertThrows(IllegalArgumentException.class, () -> ConnectionSettings.resolveToken("", old, true));
        assertThrows(IllegalArgumentException.class, () -> ConnectionSettings.resolveToken("  ", old, true));
        assertEquals(old, ConnectionSettings.resolveToken("", old, false));
        String next = "next-token-".repeat(6);
        assertEquals(next, ConnectionSettings.resolveToken("  " + next + "\n", old, true));
    }

    @Test public void persistedKeyIsReadBackAndPendingClaimSurvivesSettingsRepair() throws Exception {
        SharedPreferences settings = CheckoutTest.inMemoryPreferences();
        SharedPreferences checkout = CheckoutTest.inMemoryPreferences();
        CheckoutJournal journal = new CheckoutJournal(checkout);
        String pending = journal.pendingClaim();
        String next = "0".repeat(48);
        assertEquals("f9a2ba511957", ConnectionSettings.save(settings, "https://staging/api", next, "ADULT=uuid", "bank"));
        assertEquals(next, settings.getString("token", ""));
        assertEquals("https://staging/api", settings.getString("url", ""));
        assertEquals("ADULT=uuid", settings.getString("products", ""));
        assertEquals("bank", settings.getString("cardPerformer", ""));
        assertEquals(pending, new CheckoutJournal(checkout).pendingClaim());
        assertNull(new CheckoutJournal(checkout).current());
    }

    @Test public void failedCommitCannotReportSuccessfulKeyReplacement() {
        SharedPreferences disk = CheckoutTest.inMemoryPreferences();
        disk.edit().putString("token", "previous").commit();
        SharedPreferences failing = (SharedPreferences) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{SharedPreferences.class}, (proxy, method, args) -> {
                    if (!"edit".equals(method.getName())) return method.invoke(disk, args);
                    SharedPreferences.Editor editor = disk.edit();
                    return Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[]{SharedPreferences.Editor.class},
                            (p, command, values) -> {
                                if ("commit".equals(command.getName())) return false;
                                command.invoke(editor, values); return p;
                            });
                });
        assertThrows(IllegalStateException.class, () -> ConnectionSettings.save(failing, "https://staging/api", "new", "products", "bank"));
        assertEquals("previous", disk.getString("token", ""));
    }

    @Test public void inconsistentReadbackIsReportedInsteadOfSuccess() {
        SharedPreferences disk = CheckoutTest.inMemoryPreferences();
        SharedPreferences inconsistent = (SharedPreferences) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{SharedPreferences.class}, (proxy, method, args) -> {
                    if ("getString".equals(method.getName()) && "token".equals(args[0])) return "stale";
                    return method.invoke(disk, args);
                });
        assertThrows(IllegalStateException.class, () -> ConnectionSettings.save(inconsistent, "https://staging/api", "new", "products", "bank"));
    }
}
