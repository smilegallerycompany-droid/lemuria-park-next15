"use strict";

function StandaloneExtras({ React, jsx, products, shiftId, refreshShift }) {
  const h = jsx.jsx;
  const list = (products ?? []).filter((product) =>
    ["FEED", "PHOTO"].includes(product.code) && product.unitPriceAmount > 0,
  );
  const [code, setCode] = React.useState("");
  const [name, setName] = React.useState("");
  const [price, setPrice] = React.useState("");
  const [quantity, setQuantity] = React.useState("1");
  const [method, setMethod] = React.useState("CASH");
  const [pending, setPending] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState(null);
  const submitting = React.useRef(false);
  const current = list.find((product) => product.code === code);
  const units = Number(quantity);
  const manual = code === "BALABAS";
  const priceText = price.trim().replace(",", ".");
  const unitPrice = manual
    ? (/^\d{1,7}(?:\.\d{1,2})?$/.test(priceText) ? Math.round(Number(priceText) * 100) : 0)
    : current?.unitPriceAmount;
  const valid = Boolean((current || (manual && name.trim() && unitPrice > 0)) && unitPrice * units <= 2147483647 && Number.isInteger(units) && units > 0 && units <= 100);
  const quantityLocked = Boolean(pending) || busy;
  const stepStyle = { width: "100%", minHeight: 48, padding: 0, fontSize: 23, lineHeight: 1 };
  function changeQuantity(delta) {
    setQuantity((previous) => String(Math.min(100, Math.max(1, (Number(previous) || 0) + delta))));
  }
  const storageKey = "lemuria-extras-sale:" + shiftId;
  const currency = new Intl.NumberFormat("ru-RU", {
    style: "currency", currency: "RUB", maximumFractionDigits: 2,
  });

  React.useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (saved?.shiftId === shiftId && saved.id && ["FEED_SALE", "PHOTO_SALE", "BALABAS_SALE"].includes(saved.kind)) {
        setCode(saved.kind.replace("_SALE", ""));
        if (saved.kind === "BALABAS_SALE") {
          setName(saved.person);
          setPrice(String(saved.amountKopecks / saved.quantity / 100));
        }
        setQuantity(String(saved.quantity));
        setMethod(saved.note === "Перевод" ? "TRANSFER" : saved.method);
        setPending(saved);
      }
    } catch {}
  }, [shiftId, storageKey]);

  async function submit(event) {
    event.preventDefault();
    if (submitting.current || (!pending && !valid)) return;
    const sale = pending ?? {
      id: crypto.randomUUID(),
      shiftId,
      kind: code + "_SALE",
      amountKopecks: unitPrice * units,
      quantity: units,
      method: method === "TRANSFER" ? "CARD" : method,
      person: manual ? name.trim() : "",
      note: manual ? ({ CASH: "Наличные", CARD: "Карта", TRANSFER: "Перевод" })[method] : "Продажа без билета",
    };
    const clearPending = () => {
      try { sessionStorage.removeItem(storageKey); } catch {}
      setPending(null);
    };
    submitting.current = true;
    setBusy(true);
    setPending(sale);
    setMessage(null);
    try {
      try { sessionStorage.setItem(storageKey, JSON.stringify(sale)); } catch {}
      const response = await fetch("/api/cashier/shift/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sale),
        signal: AbortSignal.timeout(12000),
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) {
        if (payload?.error?.code === "PRICE_NOT_CONFIGURED" ||
            payload?.error?.code === "INVALID_TICKET_TYPE") clearPending();
        throw new Error(payload?.error?.message || "Не удалось подтвердить запись продажи.");
      }
      clearPending();
      setCode("");
      setName("");
      setPrice("");
      setQuantity("1");
      setMessage({ ok: true, text: "Продажа сохранена в отчёте смены." });
      Promise.resolve().then(refreshShift).catch(() => {});
    } catch (error) {
      setMessage({ ok: false, text: error?.message || "Не удалось подтвердить запись продажи." });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return jsx.jsxs("section", {
    "aria-label": "Продажа без билета",
    className: "cashier-ops-card no-print",
    style: { padding: 16, marginBottom: 16, background: "#eef4eb", borderRadius: 16, border: "1px solid #c7d7c1" },
    children: [
      h("h2", { className: "font-display text-xl font-semibold text-forest", children: "Продажа без билета" }),
      jsx.jsx("div", {
        className: "cashier-quick-actions",
        style: { display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 },
        children: [...list, { code: "BALABAS" }].map((product) => h("button", {
          type: "button", disabled: Boolean(pending),
          "aria-pressed": code === product.code,
          className: "cashier-btn " + (code === product.code ? "cashier-btn-primary" : "cashier-btn-ghost"),
          onClick: () => { setCode(product.code); setMethod("CASH"); setQuantity("1"); setMessage(null); },
          children: product.code === "BALABAS" ? "Балабас" : (product.code === "FEED" ? "Корм" : "Фото") + " · " +
            currency.format(product.unitPriceAmount / 100),
        }, product.code)),
      }),
      (current || manual || pending) ? jsx.jsxs("form", {
        onSubmit: submit, style: { display: "grid", gap: 10, marginTop: 12 },
        children: [
          manual ? jsx.jsxs("label", { children: ["Название товара ", h("input", {
            value: name, required: true, maxLength: 80, disabled: quantityLocked,
            onChange: event => setName(event.target.value),
          })] }) : null,
          manual ? jsx.jsxs("label", { children: ["Цена за штуку, ₽ ", h("input", {
            value: price, required: true, inputMode: "decimal", disabled: quantityLocked,
            onChange: event => setPrice(event.target.value),
          })] }) : null,
          jsx.jsxs("div", {
            style: { display: "grid", gap: 6, maxWidth: 232 },
            children: [
              h("label", {
                htmlFor: "standalone-extras-quantity",
                style: { color: "#294334", fontWeight: 650 },
                children: "Количество",
              }),
              jsx.jsxs("div", {
                style: { display: "grid", gridTemplateColumns: "48px minmax(48px, 1fr) 48px", gap: 8 },
                children: [
                  h("button", {
                    type: "button",
                    "aria-label": "Уменьшить количество",
                    disabled: quantityLocked || units <= 1,
                    onClick: () => changeQuantity(-1),
                    className: "cashier-btn cashier-btn-ghost",
                    style: stepStyle,
                    children: "−",
                  }),
                  h("input", {
                    id: "standalone-extras-quantity", type: "text", inputMode: "numeric",
                    maxLength: 3, required: true, autoComplete: "off",
                    value: quantity, disabled: quantityLocked,
                    onChange: (event) => {
                      const digits = event.target.value.replace(/[^0-9]/g, "");
                      setQuantity(digits === "" ? "" : String(Math.min(100, Number(digits))));
                    },
                    onBlur: () => { if (units < 1) setQuantity("1"); },
                    style: {
                      width: "100%", minWidth: 0, minHeight: 48, textAlign: "center",
                      color: "#203b2b", background: "#fff", border: "1px solid #a9bda7",
                      borderRadius: 10, fontSize: 22, fontWeight: 700, fontVariantNumeric: "tabular-nums",
                    },
                  }),
                  h("button", {
                    type: "button",
                    "aria-label": "Увеличить количество",
                    disabled: quantityLocked || units >= 100,
                    onClick: () => changeQuantity(1),
                    className: "cashier-btn cashier-btn-primary",
                    style: stepStyle,
                    children: "+",
                  }),
                ],
              }),
            ],
          }),
          jsx.jsxs("label", {
            children: ["Оплата ", jsx.jsxs("select", {
              value: method, disabled: Boolean(pending),
              onChange: (event) => setMethod(event.target.value),
              className: "border rounded-lg px-2 py-1",
              children: [
                h("option", { value: "CASH", children: "Наличные" }),
                h("option", { value: "CARD", children: "Карта" }),
                manual ? h("option", { value: "TRANSFER", children: "Перевод" }) : null,
              ],
            })],
          }),
          h("strong", { children: "К оплате " + currency.format(
            (pending?.amountKopecks ?? (valid ? unitPrice * units : 0)) / 100,
          ) }),
          pending && !busy ? h("p", { children: "Статус записи неизвестен. Повтор сохранит ту же продажу." }) : null,
          h("button", {
            type: "submit", disabled: busy || (!valid && !pending),
            className: "cashier-btn cashier-btn-primary",
            children: busy ? "Сохраняю…" : pending ? "Повторить проверку" :
              method === "CASH" ? "Наличные получены · сохранить" : method === "TRANSFER" ? "Перевод получен · сохранить" : "Оплата картой подтверждена · сохранить",
          }),
        ],
      }) : null,
      message ? h("p", { role: message.ok ? "status" : "alert", children: message.text }) : null,
    ],
  });
}

module.exports = { StandaloneExtras };
