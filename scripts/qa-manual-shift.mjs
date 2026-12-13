// Isolated local PostgreSQL only. No terminal, real acquiring or outbound mail.
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { chromium, request } from "playwright";
import { hash } from "bcryptjs";
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";

const dbUrl = new URL(process.env.DATABASE_URL);
assert.equal(dbUrl.hostname, "127.0.0.1");
assert.equal(dbUrl.pathname, "/lemuria_staging");
assert.equal(process.env.APP_ENV, "staging");
assert.equal(process.env.EMAIL_API_ENDPOINT, "http://127.0.0.1:3312/mail");
assert(!process.env.YUKASSA_SECRET_KEY);
const db = new PrismaClient();
const baseURL = "http://127.0.0.1:3309";
const messages = [];
const mock = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  messages.push(JSON.parse(body));
  res.writeHead(messages.length === 1 ? 503 : 200);
  res.end("{}");
});
await new Promise((r) => mock.listen(3312, "127.0.0.1", r));
const run = randomUUID();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const ctx = await browser.newContext({
  baseURL,
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  timezoneId: "Europe/Moscow",
});
const page = await ctx.newPage();
page.setDefaultTimeout(7000);
page.on("pageerror", (e) => console.log("browser error", e.message));
page.on("response", async (r) => {
  if (r.status() >= 400 && r.url().includes("/api/"))
    console.log(
      "HTTP",
      r.status(),
      r.url().split("?")[0],
      (await r.text().catch(() => "")).slice(0, 200),
    );
});
const field = (s, v) => page.getByLabel(s, { exact: true }).fill(String(v));
const click = (s) => page.getByRole("button", { name: s, exact: true }).click();
const wait = (s) => page.getByText(s, { exact: false }).first().waitFor();
const api = ctx.request;
async function call(path, data, client = api) {
  const r = await client.post(path, { data });
  const json = await r.json();
  assert(r.ok(), JSON.stringify(json.error));
  return json.data;
}
const post = (path, data) => call("/api/public/" + path, data);
const state = async () => (await (await api.get("/api/cashier/shift")).json()).data.shift;
const password = randomBytes(18).toString("hex");
const serial = String(Date.now()) + "123";
const shiftNumber = "71";
const email = "qa-" + run + "@example.invalid";
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Saratov" }).format(new Date());
try {
  const location = await db.location.upsert({
    where: { slug: "saratov" },
    update: {},
    create: {
      slug: "saratov",
      city: "Саратов",
      name: "Лемурия Парк · Тест",
      address: "TEST",
      timezone: "Europe/Saratov",
      status: "ACTIVE",
    },
  });
  const locationId = location.id;
  assert.equal(location.address, "TEST");
  const passwordHash = await hash(password, 10);
  for (const role of ["CASHIER", "DIRECTOR"])
    await db.user.create({
      data: {
        name: "QA " + role,
        role,
        email: role === "CASHIER" ? email : "dir-" + email,
        passwordHash,
        locations: { create: { locationId } },
      },
    });
  for (const [code, name, priceAmount] of [
    ["ADULT", "Взрослый", 110000],
    ["CHILD", "Детский", 100000],
  ]) {
    const type = await db.ticketType.upsert({
      where: { code },
      update: {},
      create: { code, name },
    });
    for (const dayType of ["WEEKDAY", "WEEKEND"])
      await db.priceRule.createMany({
        data: [
          {
            locationId,
            dayType,
            ticketTypeId: type.id,
            priceAmount,
            validFrom: new Date("2026-01-01"),
          },
        ],
        skipDuplicates: true,
      });
  }
  const sessions = [];
  for (const time of ["10:30", "13:00", "16:00", "17:00", "18:00", "19:30", "20:30"]) {
    const startsAt = new Date(date + "T" + time + ":00+04:00");
    const s =
      (await db.session.findFirst({ where: { locationId, startsAt } })) ??
      (await db.session.create({
        data: { locationId, startsAt, endsAt: new Date(+startsAt + 1200000), capacity: 15 },
      }));
    if (+startsAt > Date.now() && !["13:00", "17:00"].includes(time)) sessions.push(s);
  }
  const session = sessions.at(-1);
  assert(session, "Run before 20:30 Saratov");
  await page.goto("/cashier/login");
  await page.locator('[name="email"]').fill(email);
  await page.locator('[name="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await wait("Номер ФН");
  await field("Номер ФН", serial);
  await field("Смена устройства", shiftNumber);
  await field("Наличные в кассе на начало, ₽", 500);
  await page.getByTestId("open-shift-form").getByRole("button").click();
  await wait("Способ оплаты");
  await page.reload();
  await wait("Способ оплаты");
  assert.equal((await api.get("/api/admin/users")).status(), 403);
  assert.equal((await api.get("/api/director/staff")).status(), 403);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const shift = await state();
  assert.equal(shift.registerShift, serial + ":" + shiftNumber);
  const path = "/api/cashier/manual?shift=" + shift.id;
  console.log("CASHIER open and reload OK", shift.id);
  const options = await page.locator("select").first().innerText();
  assert(!options.includes("13:00") && !options.includes("17:00") && !options.includes("10:30"));
  assert(options.includes("20:30"));
  async function sale({
    adult = 0,
    child = 0,
    feed = 0,
    goods,
    cash = 0,
    card = 0,
    fd,
    drop = false,
  }) {
    await wait("Способ оплаты");
    if (adult + child) await page.locator("select").first().selectOption(session.publicId);
    for (const [n, label] of [
      [adult, "Взрослый"],
      [child, "Детский"],
      [feed, "Корм"],
    ])
      for (let i = 0; i < n; i++) await click("Добавить " + label);
    if (goods) {
      await page.locator("summary").click();
      await field("Название товара", goods);
      await field("Цена, ₽", cash || card);
    }
    await page
      .locator("select")
      .last()
      .selectOption(cash && card ? "mixed" : cash ? "cash" : "card");
    if (cash && card) await field("Наличными, ₽", cash);
    await page.getByRole("button", { name: /Создать заказ/ }).click();
    await wait("Оплата получена и сверена");
    const pending = await db.order.findFirstOrThrow({
      where: { shiftId: shift.id, status: "AWAITING_PAYMENT" },
      include: { payments: true },
    });
    const number = pending.number;
    assert.equal(pending.totalAmount, (cash + card) * 100);
    if (adult + child) assert(pending.manualLines[0].name.includes("20 мин"));
    if (drop) {
      assert.equal(
        (await api.post("/api/public/staging-pay", { data: { orderNumber: number } })).status(),
        409,
      );
      await page.route(
        "**/api/cashier/manual?*",
        async (route) => {
          const response = await route.fetch();
          assert(response.ok());
          await route.abort("failed");
        },
        { times: 1 },
      );
    }
    await click("Оплата получена и сверена");
    if (drop) {
      await wait("Ответ потерян");
      await page.reload();
      await wait("Оплата сверена кассиром");
      const o = await db.order.findUniqueOrThrow({
        where: { number },
        include: { payments: true, tickets: true },
      });
      assert(o.manualPaidAt);
      assert.equal(o.manualFiscalKey, null);
      assert.equal(o.tickets.length, 0);
      assert.equal(o.payments[0].status, "PENDING");
      assert.equal((await state()).salesTotal, 0);
      assert.equal(
        (await api.patch("/api/cashier/shift", { data: { closingCashAmount: 50000 } })).status(),
        409,
      );
      console.log("Lost ACK", number, o.status, "observed, pending fiscal, no revenue/tickets");
    }
    if (fd === 11) await page.locator('input[type="datetime-local"]').fill(date + "T10:20");
    await field("Смена на чеке", shiftNumber);
    await field("Номер ФД", fd);
    await field("Фискальный признак", "98765");
    if (cash) await field("Наличные по чеку, ₽", cash);
    if (card) await field("Карта по чеку, ₽", card);
    const proof = {
      action: "receipt",
      number,
      registerShift: shiftNumber,
      fd: String(fd),
      sign: "98765",
      cash: cash * 100,
      card: card * 100,
    };
    if (drop) {
      assert.equal(
        (await api.post(path, { data: { ...proof, registerShift: "70" } })).status(),
        409,
      );
      await page.route(
        "**/api/cashier/manual?*",
        async (route) => {
          const r = await route.fetch();
          assert(r.ok());
          await route.abort("failed");
        },
        { times: 1 },
      );
    }
    await click("Сверить и записать чек");
    if (drop) {
      await wait("Ответ потерян");
      await page.reload();
    }
    await wait("Чек учтён");
    await Promise.all([call(path, proof), call(path, proof)]);
    const o = await db.order.findUniqueOrThrow({
      where: { number },
      include: { payments: true, tickets: true },
    });
    assert.equal(o.status, "PAID");
    assert.equal(o.tickets.length, adult + child);
    assert.equal(o.payments.length, Number(!!cash) + Number(!!card));
    assert.equal(
      o.payments.filter((p) => p.status === "SUCCEEDED").reduce((n, p) => p.amount + n, 0),
      o.totalAmount,
    );
    console.log(number, fd, JSON.stringify(o.manualLines), cash, card, "tickets", o.tickets.length);
    await click("Новая продажа");
    await wait("Способ оплаты");
    return number;
  }
  await sale({ adult: 1, card: 1100, fd: 12, drop: true });
  const refundNumber = await sale({ child: 1, cash: 1000, fd: 13 });
  await sale({ adult: 1, child: 1, feed: 1, cash: 900, card: 1500, fd: 14 });
  await sale({ feed: 1, cash: 300, fd: 11 });
  await sale({ goods: "Брелок", card: 250, fd: 15 });
  const refundPath = "/api/director/orders/" + refundNumber + "/refund";
  const refund = { reason: "Тестовый возврат", confirm: true };
  assert.equal((await api.post(refundPath, { data: refund })).status(), 403);
  const director = await request.newContext({ baseURL });
  await call("/api/cashier/login", { email: "dir-" + email, password }, director);
  await call(refundPath, refund, director);
  await director.dispose();
  console.log("Refund", refundNumber, (await state()).cashRefunds);
  const booking = await post("reservations", {
    sessionPublicId: session.publicId,
    items: [{ ticketTypeCode: "ADULT", quantity: 1 }],
  });
  const online = await post("orders", {
    reservationPublicId: booking.publicId,
    customerName: "Гость QA",
    customerPhone: "+70000000000",
    customerEmail: "test@example.invalid",
  });
  await post("staging-pay", { orderNumber: online.number });
  await post("staging-pay", { orderNumber: online.number });
  const ticket = await db.ticket.findFirstOrThrow({ where: { order: { number: online.number } } });
  assert.equal(messages.length, 1);
  await page.goto("/cashier/orders");
  await page.locator("#order-search").fill(online.number);
  await click("Найти");
  await page.getByRole("button", { name: new RegExp(online.number) }).click();
  await wait("Письмо не отправилось");
  await click("Отправить билет повторно");
  await wait("Письмо отправлено");
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, messages[1].text);
  const onlineDto = (await (await api.get("/api/public/orders/" + online.number)).json()).data;
  assert.equal(onlineDto.tickets.length, 1);
  assert.equal(onlineDto.tickets[0].qrToken, ticket.qrToken);
  console.log("Online", online.number, "local mail 503 then 200, same ticket");
  await page.goto("/cashier/scan");
  await click("Ввести код вручную");
  await page.getByPlaceholder("Вставьте или отсканируйте USB-сканером").fill(ticket.qrToken);
  const scan = page.waitForResponse((r) => r.url().endsWith("/api/cashier/check-in"));
  await click("Проверить");
  assert.equal((await (await scan).json()).data.result, "SUCCESS");
  assert.equal(
    (await call("/api/cashier/check-in", { qrToken: ticket.qrToken })).result,
    "ALREADY_USED",
  );
  assert.equal(
    (await call("/api/cashier/check-in", { qrToken: "no-test-ticket" })).result,
    "INVALID",
  );
  console.log("QR scan / repeat / invalid OK");
  const end = await state();
  console.log(
    "Totals",
    JSON.stringify({
      sales: end.salesTotal,
      card: end.cardSalesAmount,
      cash: end.cashSalesAmount,
      refund: end.cashRefunds,
      expected: end.expectedCashAmount,
      online: end.separateOnline,
    }),
  );
  assert.deepEqual(
    [
      end.ordersCount,
      end.ticketsCount,
      end.cashSalesAmount,
      end.cardSalesAmount,
      end.separateOnline,
      end.cashRefunds,
      end.expectedCashAmount,
      end.salesTotal,
    ],
    [5, 4, 220000, 285000, 110000, 100000, 170000, 405000],
  );
  await page.goto("/cashier/shift");
  await page.getByRole("link", { name: "Закрыть смену" }).click();
  await field("Фактически в кассе, ₽", 1700);
  await click("Закрыть смену");
  await page.getByRole("alertdialog").getByRole("button", { name: "Закрыть смену" }).click();
  await page.getByTestId("shift-report").waitFor();
  await wait("Балабас · Брелок");
  const closed = await db.cashierShift.findUniqueOrThrow({ where: { id: shift.id } });
  assert.equal(closed.status, "CLOSED");
  assert.equal(closed.cashDifferenceAmount, 0);
  console.log("CLOSED with zero difference");
  writeFileSync(
    "/tmp/lemuria-qa-shift.json",
    JSON.stringify(
      { rows: end.receiptRows, online: online.number, cashDifference: closed.cashDifferenceAmount },
      null,
      2,
    ),
  );
} catch (e) {
  console.error(
    (
      await page
        .locator("body")
        .innerText()
        .catch(() => "")
    )
      .replace(/[a-zA-Z0-9_-]{30,}/g, "…")
      .slice(0, 1100),
  );
  throw e;
} finally {
  await browser.close();
  mock.close();
  await db.$disconnect();
}
