"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { StandaloneExtras } = require("./cashier-standalone-extras-view.cjs");
const { cashDelta, makeReport } = require("./finance-report-policy.cjs");

for (const [label, method] of [["Наличные", "CASH"], ["Карта", "CARD"], ["Перевод", "TRANSFER"]]) {
  test("Балабас · " + label, async t => {
    const state = [];
    let cursor = 0;
    const jsx = (type, props) => ({ type, ...props });
    const React = {
      useState(initial) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [state[i], value => { state[i] = value; }];
      },
      useRef: () => ({ current: false }),
      useEffect() {},
    };
    function form() {
      cursor = 0;
      const root = StandaloneExtras({ React, jsx: { jsx, jsxs: jsx }, products: [], shiftId: "shift", refreshShift() {} });
      const visit = x => x && typeof x === "object" ? [x, ...[x.children].flat(2).flatMap(visit)] : [];
      return visit(root);
    }
    form().find(x => x.children === "Балабас").onClick();
    const inputs = form().filter(x => x.type === "input" || typeof x.onChange === "function");
    inputs[0].onChange({ target: { value: "  Магнит  " } });
    inputs[1].onChange({ target: { value: "125,50" } });
    inputs[2].onChange({ target: { value: "2" } });
    inputs[3].onChange({ target: { value: method } });
    let sale;
    t.mock.method(globalThis, "fetch", async (_, init) => {
      sale = JSON.parse(init.body);
      return { ok: true, json: async () => ({ ok: true }) };
    });
    await form().find(x => x.type === "form").onSubmit({ preventDefault() {} });
    assert.equal(sale.person, "Магнит");
    assert.equal(sale.note, label);
    assert.equal(sale.amountKopecks, 25100);
    assert.equal(cashDelta(sale), method === "CASH" ? 25100 : 0);
    const report = makeReport({ payments: [], operations: [sale] });
    assert.equal(report.products.balabas.total, 25100);
    assert.equal(report.manualSales[0].note, label);
  });
}
