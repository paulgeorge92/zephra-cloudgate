import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { HttpException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { WeatherService } from './weather.service';

const india = { id: 1273874, name: 'Kochi', latitude: 9.94, longitude: 76.26, admin1: 'Kerala', country: 'India', country_code: 'IN', timezone: 'Asia/Kolkata', feature_code: 'PPL' };
const japan = { id: 1859146, name: 'Kochi', latitude: 33.55, longitude: 133.53, admin1: 'Kochi', country: 'Japan', country_code: 'JP', timezone: 'Asia/Tokyo', feature_code: 'PPLA' };
const current = { time: 1_796_749_200, temperature_2m: 27, apparent_temperature: 29, relative_humidity_2m: 68, weather_code: 2, wind_speed_10m: 8, uv_index: 0 };

async function database(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'cloudgate-weather-'));
  const url = `file:${join(folder, 'cloudgate.sqlite')}`;
  const previous = process.env.DATABASE_URL;
  execFileSync(process.execPath, ['scripts/init-sqlite.js'], { env: { ...process.env, DATABASE_URL: url }, windowsHide: true });
  process.env.DATABASE_URL = url;
  const prisma = new PrismaService();
  await prisma.$connect();
  t.after(async () => {
    await prisma.$disconnect();
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    rmSync(folder, { recursive: true, force: true });
  });
  return prisma;
}

function hasStatus(status: number) {
  return (error: unknown) => error instanceof HttpException && error.getStatus() === status;
}

test('search distinguishes same-named cities, limits results, caches requests, and respects geocoding Retry-After', async t => {
  const service = new WeatherService({} as PrismaService);
  let now = 1_796_749_200_000;
  let limited = false;
  t.mock.method(Date, 'now', () => now);
  const provider = t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.origin, 'https://geocoding-api.open-meteo.com');
    assert.equal(url.pathname, '/v1/search');
    return limited ? new Response(null, { status: 429, headers: { 'Retry-After': '90' } }) : Response.json({
      results: [india, japan, india, { ...india, id: 9, feature_code: 'ADM1' }, { ...india, id: 10, latitude: 100 },
        ...Array.from({ length: 10 }, (_, index) => ({ ...india, id: 100 + index }))],
    });
  });
  assert.deepEqual(await service.search('Ko'), []);
  assert.equal(provider.mock.callCount(), 0);
  await assert.rejects(service.search(['Kochi']), hasStatus(400));
  const [cities, duplicate] = await Promise.all([service.search('  Kochi '), service.search('kochi')]);
  assert.strictEqual(cities, duplicate);
  assert.deepEqual(cities.slice(0, 2).map(({ id, name, region, country }) => [id, name, region, country]), [
    [india.id, 'Kochi', 'Kerala', 'India'], [japan.id, 'Kochi', 'Kochi', 'Japan'],
  ]);
  assert.equal(cities.length, 10);
  assert.equal(new Set(cities.map(city => city.id)).size, 10);
  assert.ok(!cities.some(city => [9, 10].includes(city.id)));
  assert.strictEqual(await service.search('KOCHI'), cities);
  assert.equal(provider.mock.callCount(), 1);
  now += 5 * 60_000;
  limited = true;
  await assert.rejects(service.search('Kochi'), hasStatus(429));
  await assert.rejects(service.search('Berlin'), hasStatus(429));
  assert.equal(provider.mock.callCount(), 2);
  now += 90_000;
  limited = false;
  await service.search('Berlin');
  assert.equal(provider.mock.callCount(), 3);
});

test('saves the verified city in an existing SQLite database and reads it after restart', async t => {
  const prisma = await database(t);
  await prisma.configuration.create({ data: { name: 'server-profile-fixture', value: '{"name":"Example"}' } });
  const provider = t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.pathname, '/v1/get');
    return Response.json(url.searchParams.get('id') === String(india.id) ? india : japan);
  });
  const service = new WeatherService(prisma);
  assert.deepEqual(await service.getWeather(), { status: 'unconfigured' });
  assert.equal(provider.mock.callCount(), 0);
  await assert.rejects(service.saveLocation('1273874'), hasStatus(400));
  await assert.rejects(service.saveLocation(100), hasStatus(400));
  assert.equal(await service.getLocation(), null);
  await service.saveLocation(japan.id);
  const saved = await service.saveLocation(india.id);
  assert.deepEqual(saved, { provider: 'open-meteo', id: india.id, name: 'Kochi', latitude: 9.94, longitude: 76.26,
    region: 'Kerala', country: 'India', countryCode: 'IN', timezone: 'Asia/Kolkata' });
  await prisma.$disconnect();
  const restarted = new PrismaService();
  try {
    assert.deepEqual(await new WeatherService(restarted).getLocation(), saved);
    const settings = await restarted.configuration.findMany({ orderBy: { name: 'asc' } });
    assert.equal(settings.length, 2);
    assert.equal(settings[0].value, '{"name":"Example"}');
    assert.deepEqual(JSON.parse(settings[1].value), saved);
  } finally { await restarted.$disconnect(); }
});

test('shares fresh forecasts, retains a timestamped reading after throttling, and replaces the cache when the city changes', async t => {
  const prisma = await database(t);
  const weather = new WeatherService(prisma);
  let now = current.time * 1_000;
  let limited = false;
  t.mock.method(Date, 'now', () => now);
  const provider = t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/v1/get') return Response.json(url.searchParams.get('id') === String(india.id) ? india : japan);
    assert.equal(url.pathname, '/v1/forecast');
    if (limited) return new Response(null, { status: 429, headers: { 'Retry-After': '120' } });
    const latitude = Number(url.searchParams.get('latitude'));
    const isIndia = latitude === india.latitude;
    assert.equal(url.searchParams.get('timezone'), isIndia ? india.timezone : japan.timezone);
    assert.equal(Number(url.searchParams.get('longitude')), isIndia ? india.longitude : japan.longitude);
    assert.equal(url.searchParams.get('timeformat'), 'unixtime');
    return Response.json({ current: { ...current, temperature_2m: isIndia ? 27 : 12, uv_index: isIndia ? 0 : null } });
  });
  const forecastCalls = () => provider.mock.calls.filter(call => call.arguments[0].pathname === '/v1/forecast').length;
  await weather.saveLocation(india.id);
  const [first, second] = await Promise.all([weather.getWeather(), weather.getWeather()]);
  assert.deepEqual(first, second);
  assert.equal(first.status, 'current');
  assert.equal(forecastCalls(), 1);
  now += 9 * 60_000;
  assert.deepEqual(await weather.getWeather(), first);
  assert.equal(forecastCalls(), 1);
  now += 60_000;
  limited = true;
  const stale = await weather.getWeather();
  assert.equal(stale.status, 'stale');
  if (stale.status !== 'stale') return assert.fail();
  assert.equal(stale.weather.observedAt, new Date(current.time * 1_000).toISOString());
  assert.equal(stale.weather.uvIndex, 0);
  assert.equal(forecastCalls(), 2);
  await weather.saveLocation(japan.id);
  const changed = await weather.getWeather();
  assert.deepEqual(changed, { status: 'unavailable', location: await weather.getLocation() });
  assert.equal(forecastCalls(), 2);
  now += 120_000;
  limited = false;
  const refreshed = await weather.getWeather();
  assert.equal(refreshed.status, 'current');
  if (refreshed.status !== 'current') return assert.fail();
  assert.equal(refreshed.location.id, japan.id);
  assert.equal(refreshed.weather.temperature, 12);
  assert.equal(refreshed.weather.uvIndex, null);
  assert.equal(forecastCalls(), 3);
});
