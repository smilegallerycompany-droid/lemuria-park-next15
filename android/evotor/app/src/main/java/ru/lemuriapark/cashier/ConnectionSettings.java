package ru.lemuriapark.cashier;

import android.content.SharedPreferences;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Objects;

/** Credential diagnostics and verified settings writes; never resets checkout state. */
final class ConnectionSettings {
    static String keyId(String token) {
        if (token == null || token.isEmpty()) return "не задан";
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
            StringBuilder id = new StringBuilder(12);
            for (int i = 0; i < 6; i++) {
                id.append(Character.forDigit((digest[i] >>> 4) & 15, 16));
                id.append(Character.forDigit(digest[i] & 15, 16));
            }
            return id.toString();
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("Не удалось определить отпечаток ключа", impossible);
        }
    }

    static String resolveToken(String input, String previous, boolean repairing) {
        String entered = input == null ? "" : input.trim();
        if (entered.isEmpty() && repairing) {
            throw new IllegalArgumentException("Вставьте ключ подключения. Пустое поле не заменяет сохранённый ключ.");
        }
        return entered.isEmpty() ? previous : entered;
    }

    static String save(SharedPreferences preferences, String endpoint, String token,
                       String products, String bank) {
        if (!preferences.edit().putString("url", endpoint).putString("token", token)
                .putString("products", products).putString("cardPerformer", bank).commit()) {
            throw new IllegalStateException("Настройки не сохранены. Повторите сохранение.");
        }
        if (!Objects.equals(endpoint, preferences.getString("url", null)) ||
                !Objects.equals(token, preferences.getString("token", null)) ||
                !Objects.equals(products, preferences.getString("products", null)) ||
                !Objects.equals(bank, preferences.getString("cardPerformer", null))) {
            throw new IllegalStateException("Сохранённые настройки не совпали с введёнными. Проверьте ключ на главном экране.");
        }
        return keyId(preferences.getString("token", ""));
    }
}
