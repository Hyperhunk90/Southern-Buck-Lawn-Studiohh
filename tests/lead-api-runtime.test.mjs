import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { NextRequest, NextResponse } = require('next/server');
function compile(filename) {
  const source = readFileSync(join(process.cwd(), 'src/app/api/lead', filename), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}
const compiled = compile('route.ts');
const screen = { exports: {} };
vm.runInNewContext(compile('screen.ts'), screen, { filename: 'lead-screen.cjs' });

// Execute the real route, replacing only its email provider. The sandbox has no
// network globals and cannot import the real Resend SDK.
function createRouteHarness() {
  const sends = [];
  const keys = [];
  let now = 1_800_000_000_000;
  let providerError = null;
  class MockResend {
    constructor(apiKey) {
      assert.equal(apiKey, 'mock-api-key');
      this.emails = {
        send: async (payload, options) => {
          sends.push(payload);
          keys.push(options?.idempotencyKey);
          return {
            data: providerError ? null : { id: 'mock-message' },
            error: providerError,
          };
        },
      };
    }
  }

  const environment = {
    RESEND_API_KEY: 'mock-api-key',
    LEAD_TO_EMAIL: 'owner@example.invalid',
    LEAD_FROM_EMAIL: 'sender@example.invalid',
  };
  const sandbox = {
    exports: {},
    require: (name) => {
      if (name === 'next/server') return { NextRequest, NextResponse };
      if (name === 'node:crypto') return { createHash };
      if (name === './screen') return screen.exports;
      if (name === 'resend') return { Resend: MockResend };
      throw new Error(`Unexpected route import: ${name}`);
    },
    process: { env: environment },
    Date: { now: () => now },
    TextDecoder,
    Uint8Array,
    console: { error: () => {} },
  };
  vm.runInNewContext(compiled, sandbox, { filename: 'lead-route.mocked.cjs' });

  return {
    sends,
    keys,
    advance(ms) { now += ms; },
    environment,
    setProviderError(error) { providerError = error; },
    async invoke(payload, expectedStatus, expectedSendCount = 0, headers = {}) {
      const before = sends.length;
      const request = new NextRequest('http://localhost/api/lead', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      });
      const response = await sandbox.exports.POST(request);
      const result = await response.json();
      assert.equal(response.status, expectedStatus, JSON.stringify(result));
      assert.equal(sends.length - before, expectedSendCount);
      return result;
    },
  };
}

const base = {
  name: 'Autofill Test',
  phone: '225-555-0100',
  email: 'TEST@example.invalid',
  address: 'Walker, LA',
  company: 'Browser-filled legacy company',
};

test('quote with a legacy autofilled company field sends, normalizes email, and escapes HTML', async () => {
  const route = createRouteHarness();
  const result = await route.invoke({
    ...base,
    type: 'Quote Request',
    propertyType: 'Residential',
    message: '<script>test</script>',
  }, 200, 1);
  assert.equal(result.ok, true);
  assert.equal(route.sends[0].replyTo, 'test@example.invalid');
  assert.equal(route.sends[0].to, 'owner@example.invalid');
  assert.equal(route.sends[0].from, 'sender@example.invalid');
  assert.match(route.sends[0].text, /Autofill Test/);
  assert.match(route.sends[0].html, /&lt;script&gt;test&lt;\/script&gt;/);
  assert.doesNotMatch(route.sends[0].html, /<script>/);
});

test('landscape-lighting quote payload sends with complete attribution', async () => {
  const route = createRouteHarness();
  const result = await route.invoke({
    type: 'Quote Request',
    name: 'Lighting Lead Test',
    phone: '225-555-0104',
    email: 'lighting@example.invalid',
    address: 'Walker, LA 70785',
    propertyType: 'Residential',
    service: 'Landscape Lighting — Landscape lighting',
    message: 'Lighting interest: Landscape lighting. Best time to reach: Evening.',
    sourcePage: 'https://southernbucklawn.com/landscape-lighting?utm_source=google',
    landingPage: '/landscape-lighting?utm_source=google',
    referrer: 'https://www.google.com/',
    campaign: 'utm_source=google&utm_medium=organic&utm_campaign=gbp',
  }, 200, 1);

  assert.equal(result.ok, true);
  assert.match(route.sends[0].text, /Landscape Lighting — Landscape lighting/);
  assert.match(route.sends[0].text, /First landing page: \/landscape-lighting\?utm_source=google/);
  assert.match(route.sends[0].text, /utm_campaign=gbp/);
});

test('contact message with a legacy autofilled company field sends', async () => {
  const route = createRouteHarness();
  const result = await route.invoke({ ...base, type: 'Contact Message', message: 'Test contact' }, 200, 1);
  assert.equal(result.ok, true);
});

test('REO lead with a legacy autofilled company field sends and retains the real company', async () => {
  const route = createRouteHarness();
  const result = await route.invoke({
    ...base,
    type: 'REO / Property Preservation Lead',
    propertyType: 'Commercial',
    companyName: 'Autofill Test Firm',
  }, 200, 1);
  assert.equal(result.ok, true);
  assert.match(route.sends[0].text, /Company \/ HOA: Autofill Test Firm/);
});

const invalidCases = [
  ['short name', { name: 'A' }],
  ['short phone', { phone: '123' }],
  ['invalid email', { email: 'invalid' }],
  ['missing quote address', { address: '' }],
  ['missing commercial company', { propertyType: 'Commercial' }],
  ['empty contact message', { type: 'Contact Message', message: '' }],
  ['unknown form type', { type: 'Unexpected' }],
];

for (const [label, values] of invalidCases) {
  test(`legacy company field cannot bypass validation: ${label}`, async () => {
    const route = createRouteHarness();
    const result = await route.invoke({ ...base, ...values }, 400);
    assert.equal(typeof result.error, 'string');
  });
}

test('oversized body is rejected without sending', async () => {
  const route = createRouteHarness();
  await route.invoke({ ...base, message: 'x'.repeat(21_000) }, 413);
});

test('malformed JSON is rejected without sending', async () => {
  const route = createRouteHarness();
  await route.invoke('{invalid-json', 400);
});

test('email provider failure is not reported as a successful lead', async () => {
  const route = createRouteHarness();
  route.setProviderError({ name: 'validation_error', message: 'Mock failure' });
  const result = await route.invoke(base, 502, 1);
  assert.notEqual(result.ok, true);
});

test('missing email configuration is rejected without sending', async () => {
  const route = createRouteHarness();
  delete route.environment.RESEND_API_KEY;
  await route.invoke(base, 503);
});

const pitches = [
  'We built a site for your company to bring in more calls. Can we put it live?',
  'I have a free Facebook ad ready to run. May I send it over?',
  'We can help with S\u200bEO. Would you like a free audit?',
  'Would you be interested in more lawn care leads?',
  'Can you take on more mowing leads?',
  'Our AI receptionist is trained on your business. Book a demo.',
  'We specialize in removing negative reviews for a fee.',
  'I’ve made a quick\ndemo. Try our software today!',
  'Claim your listing now. Join our marketplace with no commission.',
  'Promote your business with our software. Reply “STOP” to opt out.',
];

for (const type of ['Quote Request', 'Contact Message']) {
  test(type + ' rejects sales pitches before email and allows a corrected request', async () => {
    const route = createRouteHarness();
    for (const message of pitches) {
      const response = await route.invoke({ ...base, type, message }, 422);
      assert.notEqual(response.ok, true);
      assert.match(response.error, /try again/i);
    }
    await route.invoke({ ...base, type, message: 'Can you mow the vacant lot next week?' }, 200, 1);
  });
}

test('ordinary customer wording, bid links and marketing attribution still send', async () => {
  const route = createRouteHarness();
  for (const message of [
    'Call me',
    'Found your website through Google reviews and a Facebook ad. Can you remove weeds?',
    'I missed calls from you. Can we set it up for Friday?',
    'We built a site for our HOA. Scope: https://example.org/bid Photos: https://example.org/photos',
    'Unsubscribe me from weekly service after the final mow. https://example.org/map',
    'Our business is a digital marketing firm. Need a quote for the front beds.',
    'We offer SEO services and we need lawn care at our office.',
    'I build websites. My yard is overgrown.',
    'We need more parking for customers. Can you move the sprinklers and remove bushes?',
    'Can you give us a free estimate for landscape lighting at our new site?',
    '¿Cuánto cuesta cortar el césped?',
  ]) {
    await route.invoke({
      ...base, type: 'Contact Message', message, email: '',
      campaign: 'utm_source=seo&utm_content=free audit',
      referrer: 'https://example.org/?text=we offer seo',
    }, 200, 1);
  }
  await route.invoke({ name: 'Al', phone: '3055550101', address: 'Walker' }, 200, 1);
});

test('a quote cannot move a sales pitch into the address field', async () => {
  await createRouteHarness().invoke({ ...base, address: pitches[0] }, 422);
});

test('explicit cross-site form posts fail while same-origin posts work', async () => {
  const route = createRouteHarness();
  await route.invoke(base, 403, 0, { 'sec-fetch-site': 'cross-site' });
  await route.invoke(base, 200, 1, { 'sec-fetch-site': 'same-origin' });
});

test('only identical retries in the same time window share a provider key', async () => {
  const route = createRouteHarness();
  const lead = { ...base, propertyType: 'HOA / Multi-property', companyName: 'Example HOA' };
  await route.invoke(lead, 200, 1);
  await route.invoke(lead, 200, 1);
  await route.invoke({ ...lead, address: 'Second entrance, Watson' }, 200, 1);
  await route.invoke({ ...lead, message: 'Also include mulch.' }, 200, 1);
  route.advance(600_000);
  await route.invoke(lead, 200, 1);
  assert.match(route.keys[0], /^lead\/\d+\/[a-f0-9]{64}$/);
  assert.equal(route.keys[0], route.keys[1]);
  assert.equal(new Set(route.keys).size, 4);
});
