"use strict";

const assert = require("node:assert/strict");

function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, "Unexpected cashier build: " + before);
  return source.replace(before, () => after);
}

// This module targets the cashier files from the verified 43000d6e release.
// The separate public booking routes retain their own accompaniment policy.
function patchWorkspace(source) {
  const marker = "e2=(0,P.O3)(eb,null!=(b=null==$?void 0:$.ticketTypes)?b:[])";
  source = replaceOnce(source, marker,
    'companionKey=JSON.stringify([W?.id,eY?.publicId,eb]),[confirmedKey,setConfirmedKey]=(0,a.useState)(null),needsCompanion=' +
    marker.slice(3) + ',e2=needsCompanion&&confirmedKey!==companionKey');
  const warning = 'e2?(0,s.jsx)("p",{className:"mt-3 text-sm font-semibold text-orange",role:"alert",children:D.P.cashierWarning}):null';
  source = replaceOnce(source, warning,
    'needsCompanion?(0,s.jsxs)("label",{children:[(0,s.jsx)("input",{type:"checkbox",checked:!e2,onChange:event=>setConfirmedKey(event.target.checked?companionKey:null)})," У сопровождающего есть отдельный взрослый билет"]}):null');
  return replaceOnce(source, 'eH.current=null,e_(null),eM(null),eS("Продажа ',
    'setConfirmedKey(null),eH.current=null,e_(null),eM(null),eS("Продажа ');
}

function patchCashierPricing(source) {
  // Calculating a quote does not admit a visitor or issue a ticket. The sale
  // route independently checks the cashier's confirmation before committing.
  source = replaceOnce(source, '(0,k.Jd)(h,i);let j=', 'let j=');
  return replaceOnce(source, '(0,k.Jd)(o,t),(0,g.vu)', '(0,g.vu)');
}

function patchCashierSale(source) {
  const rule = '(0,K.Jd)(l,m),(0,K.W9)';
  return replaceOnce(source, rule, 'b.adultCompanionConfirmed===true||' + rule);
}

module.exports = { patchWorkspace, patchCashierPricing, patchCashierSale };
