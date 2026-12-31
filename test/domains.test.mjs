import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveDomain, withDomainSystem, domainSystem, CORE_PROMPT } from '../lib/domains.js';

test('DOM-01 model domain: lõi Thomas + luật ngành đứng đầu, hướng dẫn của doanh nghiệp nối sau', () => {
  const dom = resolveDomain('thomas-homestay');
  const out = withDomainSystem(dom, [{ role: 'system', content: 'Xưng em. Tên: Here' }, { role: 'user', content: 'hi' }]);
  assert.equal(out.length, 2);
  assert.ok(out[0].content.startsWith(domainSystem(dom)));
  assert.match(out[0].content, /không phải người thật/); assert.match(out[0].content, /Không xác nhận đã đặt phòng/);
  assert.ok(out[0].content.indexOf(CORE_PROMPT) < out[0].content.indexOf('Xưng em'));
});

test('DOM-02 không có system của khách thì thêm mới; không đổi mảng gốc; phần đầu giống hệt giữa các khách (dùng lại được)', () => {
  const dom = resolveDomain('thomas-homestay');
  const msgs = [{ role: 'user', content: 'hi' }];
  const out = withDomainSystem(dom, msgs);
  assert.equal(out[0].role, 'system'); assert.equal(out.length, 2); assert.equal(msgs.length, 1);
  const a = withDomainSystem(dom, [{ role: 'system', content: 'A' }, ...msgs])[0].content;
  const b = withDomainSystem(dom, [{ role: 'system', content: 'B' }, ...msgs])[0].content;
  assert.equal(a.slice(0, domainSystem(dom).length), b.slice(0, domainSystem(dom).length));
});
