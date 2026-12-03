import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskPhone, coarsenCoordinate, maskUrlCredentials, sanitizeLogMessage } from '../../src/utils/mask.util';

test('maskPhone keeps first/last 3 digits', () => {
  assert.equal(maskPhone('0981000001'), '098****001');
  assert.equal(maskPhone('+84 981 000 001'), '849*****001');
  assert.equal(maskPhone('123'), '***');
  assert.equal(maskPhone(null), '');
});

test('coarsenCoordinate rounds to 3 decimals', () => {
  assert.equal(coarsenCoordinate(10.84651234), 10.847);
  assert.equal(coarsenCoordinate(106.7595), 106.76);
});

test('credentials are hidden from URLs and log messages', () => {
  assert.equal(maskUrlCredentials('amqps://user:pass@host.cloudamqp.com/vhost'), 'amqps://***@host.cloudamqp.com/vhost');
  assert.equal(sanitizeLogMessage('connect redis://:secret@localhost:6379 failed'), 'connect redis://***@localhost:6379 failed');
});
