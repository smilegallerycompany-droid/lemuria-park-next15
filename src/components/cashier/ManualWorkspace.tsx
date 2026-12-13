"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost, ApiClientError } from "@/lib/api/client";
import type { CashierSessionsResponse } from "@/lib/api/cashier";
import { formatMoneyFromKopecks as money } from "@/lib/utils";
import { OpenShiftForm } from "./OpenShiftForm";
import { useCashierShift } from "./CashierShiftProvider";
import type { ShiftDto } from "./shift-types";
import type { registerOperation } from "@/server/services/manual-register";

type Sale = Awaited<ReturnType<typeof registerOperation>>;
type Menu = CashierSessionsResponse & { duration: number; sessionAnchor?: string };
type Action = NonNullable<Parameters<typeof registerOperation>[3]>;
const rub = (s: string) =>
  /^\d{1,7}([.,]\d{1,2})?$/.test(s) ? Math.round(Number(s.replace(",", ".")) * 100) : 0;
export function ManualWorkspace({ feedPrice }: { feedPrice: number | null }) {
  const { loading, shift, error } = useCashierShift();
  return (
    <div className="mx-auto max-w-2xl space-y-3 pb-12">
      <p className="rounded-xl bg-amber-100 p-3 text-sm font-bold">
        Тест · Ручная сверка. CRM не списывает деньги и не печатает чек.
      </p>
      {loading ? (
        <p>Проверяем смену…</p>
      ) : error ? (
        <p role="alert">{error} Обновите страницу.</p>
      ) : !shift ? (
        <OpenShiftForm manual />
      ) : (
        <Register key={shift.id} shift={shift} feedPrice={feedPrice} />
      )}
    </div>
  );
}
function Register({ shift, feedPrice }: { shift: ShiftDto; feedPrice: number | null }) {
  const { reload } = useCashierShift();
  const [menu, setMenu] = useState<Menu>(),
    [order, setOrder] = useState<Sale>(null);
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false);
  const [session, setSession] = useState(""),
    [reserve, setReserve] = useState(false);
  const [adult, setAdult] = useState(0),
    [child, setChild] = useState(0),
    [feed, setFeed] = useState(0);
  const [name, setName] = useState(""),
    [price, setPrice] = useState(""),
    [method, setMethod] = useState("cash"),
    [part, setPart] = useState("");
  const [earlier, setEarlier] = useState("");
  const [fd, setFd] = useState(""),
    [sign, setSign] = useState(""),
    [registerShift, setRegisterShift] = useState("");
  const [paidCash, setPaidCash] = useState(""),
    [paidCard, setPaidCard] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const path = "/api/cashier/manual?shift=" + encodeURIComponent(shift.id),
    journal = "lemuria.manual." + shift.id;
  const refresh = useCallback(async () => {
    const data = await apiGet<Menu>(
      "/api/cashier/sessions?locationId=" + encodeURIComponent(shift.location.id),
      { signal: AbortSignal.timeout(12000) },
    );
    setMenu(data);
    setNow(Date.now());
  }, [shift.location.id]);
  const recover = useCallback(async () => {
    setReady(false);
    try {
      const key = localStorage.getItem(journal);
      const data = await apiGet<{ order: Sale }>(path + "&key=" + encodeURIComponent(key ?? ""), {
        signal: AbortSignal.timeout(12000),
      });
      setOrder(data.order);
      setError("");
      setReady(true);
      if (!data.order) await refresh();
    } catch {
      setError("Нет связи с CRM. Не повторяйте оплату. Восстановите соединение и обновите статус.");
      setReady(false);
    }
  }, [path, journal, refresh]);
  useEffect(() => {
    void recover();
    const id = setInterval(() => {
      setNow(Date.now());
      void refresh().catch(() => setMenu(undefined));
    }, 30000);
    return () => clearInterval(id);
  }, [recover, refresh]);
  const sessions =
    menu?.sessions.filter(
      (s) => Date.parse(s.startsAt) > now && (s.remaining > 0 || s.reserveRemaining),
    ) ?? [];
  const selected = sessions.find((s) => s.publicId === session);
  const ticket = (code: string) => menu?.ticketTypes.find((t) => t.code === code)?.unitPrice ?? 0;
  const total =
    adult * ticket("ADULT") + child * ticket("CHILD") + feed * (feedPrice ?? 0) + rub(price);
  const cash = method === "cash" ? total : method === "card" ? 0 : rub(part),
    card = total - cash;
  const canStart =
    menu &&
    total > 0 &&
    (!adult || ticket("ADULT")) &&
    (!child || ticket("CHILD")) &&
    (adult + child === 0
      ? menu.sessionAnchor
      : selected &&
        adult + child <= selected.remaining + (reserve ? (selected.reserveRemaining ?? 0) : 0)) &&
    (method !== "mixed" || (cash > 0 && card > 0)) &&
    ((!name && !price) || (name.trim() && rub(price) > 0));
  async function send(input: Action) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (input.action === "start") localStorage.setItem(journal, input.key);
      const data = await apiPost<{ order: Sale }>(path, input, {
        signal: AbortSignal.timeout(12000),
      });
      setOrder(data.order);
      if (data.order?.status !== "AWAITING_PAYMENT") await reload();
    } catch (e) {
      if (e instanceof ApiClientError && e.status >= 400 && e.status < 500 && e.status !== 401) {
        setError(e.message);
        if (input.action === "start") setReady(false);
      } else {
        setReady(false);
        setError("Ответ потерян. Не принимайте оплату повторно. Проверьте статус заказа.");
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const primary = "cashier-btn cashier-btn-primary w-full disabled:opacity-40";
  const input = "block w-full min-w-0 rounded-xl border border-stone-300 bg-white p-3 text-base";
  const panel = "cashier-panel space-y-3";
  const field = (
    title: string,
    value: string,
    set: (s: string) => void,
    mode: "numeric" | "decimal" | "text" = "decimal",
  ) => (
    <label className="block text-sm font-bold">
      {title}
      <input
        className={input}
        inputMode={mode}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
  const count = (label: string, value: number, set: (n: number) => void, unit: number) => (
    <div className="flex items-center justify-between gap-2">
      <div>
        <strong>{label}</strong>
        <p>{money(unit)}</p>
      </div>
      <div className="flex items-center gap-3">
        <button
          className="cashier-btn cashier-btn-ghost"
          aria-label={"Убрать " + label}
          disabled={!value}
          onClick={() => set(value - 1)}
        >
          −
        </button>
        <b>{value}</b>
        <button
          className="cashier-btn cashier-btn-ghost"
          aria-label={"Добавить " + label}
          disabled={!unit || value >= 18}
          onClick={() => set(value + 1)}
        >
          +
        </button>
      </div>
    </div>
  );
  if (!shift.registerShift)
    return <p>У смены нет привязки к устройству. Обратитесь к администратору до продажи.</p>;
  return (
    <>
      <p>
        {shift.location.city} · Смена устройства № {shift.registerShift.split(":")[1]} · ФН …
        {shift.registerShift.split(":")[0].slice(-4)}
      </p>
      {error && (
        <p role="alert" className="cashier-error">
          {error}
        </p>
      )}
      {!ready ? (
        <button className={primary} onClick={() => void recover()}>
          Обновить статус
        </button>
      ) : order ? (
        <section className={panel} aria-live="polite">
          <h2 className="text-xl font-bold">Заказ {order.number}</h2>
          {order.lines.map((l, i) => (
            <p key={i}>
              {l.name} × {l.quantity} — {money(l.amount)}
            </p>
          ))}
          <strong>Итого {money(order.total)}</strong>
          <p>
            Наличными {money(order.cash)} · По карте {money(order.card)}
          </p>
          {order.status === "AWAITING_PAYMENT" ? (
            <>
              <p className="rounded-xl bg-amber-50 p-3">
                {order.paid
                  ? "Оплата сверена кассиром. Чек не подтверждён."
                  : "Оплата не подтверждена. Чек не подтверждён."}{" "}
                Проверьте историю терминала и кассы. При сомнении не повторяйте оплату или печать.
              </p>
              {!order.paid ? (
                <>
                  <button
                    className={primary}
                    disabled={busy}
                    onClick={() =>
                      void send({
                        action: "paid",
                        number: order.number,
                        cash: order.cash,
                        card: order.card,
                      })
                    }
                  >
                    Оплата получена и сверена
                  </button>
                  <button
                    className="cashier-btn cashier-btn-ghost"
                    disabled={busy}
                    onClick={() => {
                      if (confirm("Убедились, что оплаты и чека нет?"))
                        void send({ action: "cancel", number: order.number });
                    }}
                  >
                    Отменить неоплаченный заказ
                  </button>
                </>
              ) : (
                <>
                  <p>
                    Введите данные уже пробитого чека. Для раннего чека укажите смену из документа.
                  </p>
                  {shift.location.timezone === "Europe/Saratov" && (
                    <label className="block text-sm font-bold">
                      Для раннего чека укажите дату и время по Саратову
                      <input
                        className={input}
                        type="datetime-local"
                        value={earlier}
                        onChange={(e) => setEarlier(e.target.value)}
                      />
                    </label>
                  )}
                  {field("Смена на чеке", registerShift, setRegisterShift, "numeric")}
                  {field("Номер ФД", fd, setFd, "numeric")}
                  {field("Фискальный признак", sign, setSign, "numeric")}
                  {order.cash > 0 && field("Наличные по чеку, ₽", paidCash, setPaidCash)}
                  {order.card > 0 && field("Карта по чеку, ₽", paidCard, setPaidCard)}
                  <button
                    className={primary}
                    disabled={
                      busy ||
                      !fd ||
                      !sign ||
                      !registerShift ||
                      rub(paidCash) !== order.cash ||
                      rub(paidCard) !== order.card
                    }
                    onClick={() =>
                      void send({
                        action: "receipt",
                        number: order.number,
                        registerShift,
                        fd,
                        sign,
                        ...(earlier
                          ? { earlierAt: new Date(earlier + "+04:00").toISOString() }
                          : {}),
                        cash: rub(paidCash),
                        card: rub(paidCard),
                      })
                    }
                  >
                    Сверить и записать чек
                  </button>
                </>
              )}
              <button
                disabled={busy}
                className="cashier-btn cashier-btn-ghost"
                onClick={() => void recover()}
              >
                Обновить статус
              </button>
            </>
          ) : (
            <>
              <p className="rounded-xl bg-green-100 p-3 font-bold">
                {order.fiscal ? "Чек учтён · ФД " + order.fiscal : "Заказ отменён"}
              </p>
              <button
                className={primary}
                disabled={busy}
                onClick={() => {
                  localStorage.removeItem(journal);
                  window.location.reload();
                }}
              >
                Новая продажа
              </button>
            </>
          )}
        </section>
      ) : (
        <section className={panel}>
          <h2 className="text-xl font-bold">Продажа · {menu?.duration ?? 20} минут</h2>
          <label className="block font-bold">
            Сеанс по времени площадки
            <select
              className={input}
              value={selected?.publicId ?? ""}
              onChange={(e) => {
                setSession(e.target.value);
                setReserve(false);
              }}
            >
              <option value="">Без билетов / выберите время</option>
              {sessions.map((s) => (
                <option key={s.publicId} value={s.publicId}>
                  {s.localTime} · {s.remaining} мест{" "}
                  {s.reserveRemaining ? " + " + s.reserveRemaining + " доп." : ""}
                </option>
              ))}
            </select>
          </label>
          {!!selected?.reserveRemaining && (
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={reserve}
                onChange={(e) => setReserve(e.target.checked)}
              />
              Использовать доп. места (до {selected.reserveRemaining})
            </label>
          )}
          {count("Взрослый", adult, setAdult, ticket("ADULT"))}
          {count("Детский", child, setChild, ticket("CHILD"))}
          {feedPrice && count("Корм", feed, setFeed, feedPrice)}
          <details>
            <summary className="cursor-pointer py-2 font-bold">Балабас</summary>
            {field("Название товара", name, setName, "text")}
            {field("Цена, ₽", price, setPrice)}
          </details>
          <label className="block font-bold">
            Способ оплаты
            <select className={input} value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="cash">Наличные</option>
              <option value="card">Карта</option>
              <option value="mixed">Смешанная</option>
            </select>
          </label>
          {method === "mixed" && (
            <>
              {field("Наличными, ₽", part, setPart)}
              <p>По карте {money(Math.max(0, card))}</p>
            </>
          )}
          <button
            disabled={busy || !canStart}
            className={primary}
            onClick={() =>
              void send({
                action: "start",
                key: crypto.randomUUID(),
                session: adult + child ? session : menu!.sessionAnchor!,
                adult,
                child,
                feed,
                reserve,
                cash,
                card,
                ...(name ? { goods: { name, price: rub(price) } } : {}),
              })
            }
          >
            Создать заказ · {money(total)}
          </button>
          <button className="cashier-btn cashier-btn-ghost" onClick={() => void recover()}>
            Обновить сеансы
          </button>
        </section>
      )}
    </>
  );
}
