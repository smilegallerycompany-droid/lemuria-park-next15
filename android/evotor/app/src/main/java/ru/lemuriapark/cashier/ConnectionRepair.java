package ru.lemuriapark.cashier;

/** Credential repair must not redirect a durable request to a different cashier configuration. */
final class ConnectionRepair {
    private ConnectionRepair() {}
    static void requireSameDestination(String url, String products, String bank,
                                       String savedUrl, String savedProducts, String savedBank) {
        if (!url.equals(savedUrl) || !products.equals(savedProducts) || !bank.equals(savedBank)) {
            throw new IllegalStateException("До сверки незавершённого запроса можно изменить только токен подключения");
        }
    }
}
