import {it}from'node:test';
import assert from'node:assert/strict';
import{unicodeLiteralPattern}from'@shared/utils/unicode-search';
it('matches Vietnamese case variants without relying on the DB locale',()=>{
  assert.ok(new RegExp(unicodeLiteralPattern('khách hàng')).test('KhÁch HànG'));
});
it('escapes regex metacharacters and keeps SQL-like input literal',()=>{
  const input="100% [a-z].* (sale) ' OR TRUE --";const pattern=unicodeLiteralPattern(input);
  assert.ok(new RegExp(pattern).test(input));assert.equal(new RegExp(unicodeLiteralPattern('.*')).test('anything'),false);
  assert.throws(()=>unicodeLiteralPattern('x'.repeat(121)),RangeError);
});
