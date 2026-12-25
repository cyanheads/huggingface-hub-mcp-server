/**
 * @fileoverview Tests for what hfhub_get_repo says a Space costs to run, from arguments to both result surfaces against a scripted Hub: every tier of the recorded hardware list, sleep time and replicas, which Spaces send a request, and each way the list can be missing.
 * @module tests/tools/space-hardware.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import recordSpace from '../fixtures/huggingface-hub/record-space.json' with { type: 'json' };
import hardwareList from '../fixtures/huggingface-hub/space-hardware.json' with { type: 'json' };
import { shownExtras, takeExtras } from '../helpers/record-extras.js';
import {
  callTool,
  failTool,
  json,
  never,
  quotaSpent,
  readMarkdown,
  useHub,
} from '../helpers/tool-harness.js';

const hub = useHub();
const { getRepo } = await hub.load(() => import('@/mcp-server/tools/definitions/get-repo.tool.js'));

const REPO = 'example-org/example';
const PATH = `/api/spaces/${REPO}`;
const LIST = '/api/spaces/hardware';
const SPACE = { repo_type: 'space', repo_id: REPO };
const FAILED =
  "The Hub's list of Space hardware could not be read, so hardware_details is missing. Call hfhub_get_repo again in a minute to retry.";
const UNLISTED =
  "The Hub's public list of Space hardware does not have the hardware of this Space, so its specifications and price are unknown here.";

const FREE_SLEEP =
  "This Space has no sleep time set, but the Hub's documentation has a Space on free cpu-basic hardware sleep after 48 hours without a visitor.";

const record = (runtime: object, sdk: string | undefined = 'gradio') =>
  json({ id: REPO, sdk, cardData: { license: 'mit' }, runtime: { stage: 'RUNNING', ...runtime } });
const on = (requested: string | null, rest: object = {}) => ({
  hardware: { current: null, requested },
  ...rest,
});
const paths = () => hub.requests().map(({ pathname }) => pathname);

/** Reads the Space, and checks that both surfaces hold the same. */
async function read() {
  const { blocks, data } = await callTool(getRepo, SPACE);
  expect(takeExtras(readMarkdown(blocks[0] ?? '')).extras).toEqual(shownExtras(data));
  return { data, text: blocks[0] ?? '' };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the hardware of a Space', () => {
  it.each([
    ['cpu-basic', { label: 'CPU Basic', cpu: '2 vCPU', memory: '16 GB', usd_per_minute: 0 }],
    // The Hub writes "-" for the memory it gives no value for.
    ['zero-a10g', { label: 'ZeroGPU', cpu: 'Dynamic resources', usd_per_minute: 0 }],
    [
      'a10g-small',
      {
        label: 'Nvidia A10G - small',
        cpu: '4 vCPU',
        memory: '15 GB',
        accelerator_memory: '24 GB',
        usd_per_minute: 0.016667,
      },
    ],
    // Tiers whose accelerator.model or quantity is wrong. The label is right, and so is the memory.
    [
      'l4x4',
      {
        label: '4x Nvidia L4',
        cpu: '48 vCPU',
        memory: '186 GB',
        accelerator_memory: '96 GB',
        usd_per_minute: 0.063333,
      },
    ],
    [
      'l40sx8',
      {
        label: '8x Nvidia L40S',
        cpu: '192 vCPU',
        memory: '1534 GB',
        accelerator_memory: '384 GB',
        usd_per_minute: 0.391666,
      },
    ],
  ])('is explained for %s', async (tier, details) => {
    hub.answer(PATH, record(on(tier)));
    hub.answer(LIST, json(hardwareList));
    const { data } = await read();
    expect(data.hardware_details).toStrictEqual(details);
    expect(data.hardware).toBe(tier);
    expect(data).not.toHaveProperty('notice');
  });

  it('is explained for each of the 21 tiers, from one request for the list', async () => {
    const tiers = hardwareList.map(({ name }) => name);
    expect(tiers).toHaveLength(21);
    hub.answer(LIST, json(hardwareList));
    for (const [index, tier] of tiers.entries()) {
      const repo_id = `example-org/space-${index}`;
      hub.answer(`/api/spaces/${repo_id}`, record(on(tier)));
      const { data } = await callTool(getRepo, { ...SPACE, repo_id });
      expect(data.hardware_details?.usd_per_minute, tier).toEqual(expect.any(Number));
      expect(JSON.stringify(data.hardware_details), tier).not.toMatch(/"-"/);
    }
    expect(paths().filter((path) => path === LIST)).toHaveLength(1);
  });

  it('has no price when the Hub prices it by another unit', async () => {
    hub.answer(PATH, record(on('t4-small')));
    hub.answer(LIST, json([{ name: 't4-small', unitCostUSD: 0.4, unitLabel: 'hour' }]));
    expect((await read()).data.hardware_details).toStrictEqual({});
  });

  it('is left out with a notice of its own when the list does not have it', async () => {
    hub.answer(PATH, record(on('cpu-xl', { gcTimeout: null })));
    hub.answer(LIST, json(hardwareList));
    const { data } = await read();
    expect(data).toMatchObject({ hardware: 'cpu-xl', sleep_after_seconds: null, notice: UNLISTED });
    expect(data).not.toHaveProperty('hardware_details');
  });

  it.each([
    ['a static Space', on(null, { replicas: { current: 1, requested: 1 } }), 'static'],
    [
      'a static Space with a tier',
      on('cpu-basic', { gcTimeout: 172_800, replicas: { requested: 1 } }),
      'static',
    ],
  ])('is not asked for, and no field given, for %s', async (_case, runtime, sdk) => {
    hub.answer(PATH, record(runtime, sdk));
    const { data } = await read();
    for (const field of [
      'hardware_details',
      'sleep_after_seconds',
      'replicas_requested',
      'notice',
    ]) {
      expect(data).not.toHaveProperty(field);
    }
    expect(paths()).toEqual([PATH]);
  });

  it('is not asked for when the Hub names no hardware', async () => {
    hub.answer(PATH, record(on(null, { gcTimeout: 3_600 }), undefined));
    expect((await read()).data.sleep_after_seconds).toBe(3_600);
    expect(paths()).toEqual([PATH]);
  });
});

describe('sleep time and replicas', () => {
  it.each([
    [
      'a number',
      { gcTimeout: 172_800, replicas: { current: 1, requested: 3 } },
      172_800,
      3,
      '172800',
      '3',
    ],
    [
      'never, and auto',
      { gcTimeout: null, replicas: { requested: 'auto' } },
      null,
      'auto',
      'never',
      'auto',
    ],
    ['zero replicas', { gcTimeout: 300, replicas: { requested: 0 } }, 300, 0, '300', '0'],
  ])('are %s', async (_case, runtime, sleep, replicas, sleepText, replicasText) => {
    hub.answer(PATH, record(runtime));
    const { data, text } = await read();
    expect(data).toMatchObject({ sleep_after_seconds: sleep, replicas_requested: replicas });
    expect(text).toContain(
      `**Sleeps after (seconds):** ${sleepText} | **Replicas requested:** ${replicasText}`,
    );
  });

  it.each([
    ['free hardware without a time', 'cpu-basic', null, FREE_SLEEP],
    ['free hardware with a time', 'cpu-basic', 172_800, undefined],
    ['paid hardware without a time', 't4-small', null, undefined],
    ['ZeroGPU without a time', 'zero-a10g', null, undefined],
  ])('come with the notice they need on %s', async (_case, tier, gcTimeout, notice) => {
    hub.answer(PATH, record(on(tier, { gcTimeout })));
    hub.answer(LIST, json(hardwareList));
    const { data } = await read();
    expect(data).toMatchObject({ hardware: tier, sleep_after_seconds: gcTimeout });
    expect(data.hardware_details).toBeDefined();
    expect(data.notice).toBe(notice);
  });

  it('keep their notice beside the one of a list that could not be read', async () => {
    hub.answer(PATH, record(on('cpu-basic', { gcTimeout: null })));
    hub.answer(LIST, new Response('', { status: 404 }));
    expect((await read()).data.notice).toBe(`${FAILED} ${FREE_SLEEP}`);
  });

  it.each([
    ['nothing', {}],
    ['a form of another kind', { gcTimeout: 'soon', replicas: { requested: 'many' } }],
    ['another shape', { gcTimeout: {}, replicas: [2] }],
  ])('are absent, and the record whole, when the Hub gives %s', async (_case, runtime) => {
    hub.answer(PATH, record(runtime));
    const { data } = await read();
    expect(data).toMatchObject({ repo_id: REPO, runtime_stage: 'RUNNING', licenses: ['mit'] });
    expect(data).not.toHaveProperty('sleep_after_seconds');
    expect(data).not.toHaveProperty('replicas_requested');
  });
});

describe('when the list cannot be read', () => {
  /** What the record says of the recorded Space itself, which a list that cannot be read must not cost. */
  const BEFORE = {
    repo_type: 'space',
    repo_id: 'example-user/speech-demo',
    title: 'Speech Demo',
    sdk: 'gradio',
    sdk_version: '5.24.0',
    app_file: 'app.py',
    runtime_stage: 'RUNNING',
    hardware: 'zero-a10g',
    app_url: 'https://example-user-speech-demo.hf.space',
    licenses: ['apache-2.0'],
    models: ['example-user/speech-82M'],
    likes: 3609,
  };
  const args = { ...SPACE, repo_id: recordSpace.id };

  it.each([
    ['fails twice', [new Response('', { status: 500 }), new Response('', { status: 503 })]],
    ['is refused', [new Response('', { status: 404 })]],
    ['has another form', [json({ tiers: [] })]],
    ['is on a spent quota', [quotaSpent(200)]],
    ['never comes', [never]],
  ])('the record still comes, within 2 seconds, when it %s', async (_case, answers) => {
    vi.useFakeTimers();
    hub.answer(`/api/spaces/${recordSpace.id}`, json(recordSpace));
    hub.answer(LIST, ...answers);
    const pending = callTool(getRepo, args);
    await vi.advanceTimersByTimeAsync(2_000);
    const { data } = await pending;
    expect(data).toMatchObject({ ...BEFORE, notice: FAILED });
    expect(data).not.toHaveProperty('hardware_details');
  });

  it('is not tried again for a minute, so an outage slows one call and not each', async () => {
    vi.useFakeTimers();
    hub.answer(LIST, new Response('', { status: 404 }), json(hardwareList));
    for (const name of ['a', 'b', 'c']) {
      hub.answer(`/api/spaces/example-org/${name}`, record(on('cpu-basic')));
      const { data } = await callTool(getRepo, { ...SPACE, repo_id: `example-org/${name}` });
      expect(data.notice).toBe(FAILED);
    }
    expect(paths().filter((path) => path === LIST)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    hub.answer('/api/spaces/example-org/d', record(on('cpu-basic')));
    const { data } = await callTool(getRepo, { ...SPACE, repo_id: 'example-org/d' });
    expect(data.hardware_details?.label).toBe('CPU Basic');
  });

  it('an old list is served, and said to be old', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-22T12:00:00Z') });
    hub.answer(PATH, record(on('t4-small')), record(on('t4-small')));
    hub.answer(LIST, json(hardwareList), new Response('', { status: 404 }));
    await read();
    await vi.advanceTimersByTimeAsync(86_400_000);
    const { data } = await read();
    expect(data.hardware_details?.usd_per_minute).toBe(0.006667);
    expect(data.notice).toBe(
      "The Hub's list of Space hardware could not be refreshed: hardware_details is as of 2026-12-22T12:00:00.000Z, and the price may have changed.",
    );
  });

  it('a cancelled call fails as cancelled, and leaves the load to the others', async () => {
    const caller = new AbortController();
    let finish = (_response: Response): void => undefined;
    hub.answer(PATH, record(on('cpu-basic')));
    hub.answer('/api/spaces/example-org/other', record(on('cpu-basic')));
    hub.answer(LIST, () => new Promise<Response>((resolve) => (finish = resolve)));
    const cancelled = failTool(getRepo, SPACE, { signal: caller.signal });
    const other = callTool(getRepo, { ...SPACE, repo_id: 'example-org/other' });
    await vi.waitFor(() => expect(paths()).toContain(LIST));
    caller.abort();
    expect(await cancelled).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('aborted'),
    });
    finish(Response.json(hardwareList));
    expect((await other).data.hardware_details?.label).toBe('CPU Basic');
  });
});
