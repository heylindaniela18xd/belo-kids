import assert from "node:assert/strict";
import test from "node:test";
import { hashDemoOperatorPin, validDemoPinHash, createDemoPinVerifier } from "../src/demo/operator-pin.ts";

test("PIN privado: hash con sal, formato estricto y verificación", () => {
  const hash=hashDemoOperatorPin("123456");
  assert.ok(validDemoPinHash(hash));
  assert.notEqual(hash,hashDemoOperatorPin("123456"));
  assert.throws(()=>hashDemoOperatorPin("123"));
  assert.throws(()=>createDemoPinVerifier(""));
  const verify=createDemoPinVerifier(hash);
  assert.equal(verify(undefined),"invalid");
  assert.equal(verify("654321"),"invalid");
  assert.equal(verify("123456"),"ok");
});

test("cinco intentos bloquean el PIN correcto durante cinco minutos", () => {
  let now=0;
  const verify=createDemoPinVerifier(hashDemoOperatorPin("123456"),()=>now);
  for(let i=0;i<5;i++)assert.equal(verify("000000"),"invalid");
  assert.equal(verify("123456"),"locked");
  now=299999;assert.equal(verify("123456"),"locked");
  now=300000;assert.equal(verify("123456"),"ok");
  assert.equal(verify("000000"),"invalid");
});
