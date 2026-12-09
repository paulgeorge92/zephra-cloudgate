import { BadGatewayException, BadRequestException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { logServerError } from '../shared/server-logging';
import type { DashboardWeather, WeatherLocation, WeatherStats } from '../shared/types';

const locationKey = 'weather_location';
const geocodingHost = 'https://geocoding-api.open-meteo.com';
const forecastUrl = 'https://api.open-meteo.com/v1/forecast';
const searchTtlMs = 5 * 60_000;
const forecastTtlMs = 10 * 60_000;
const retryMs = 60_000;
const maxSearchEntries = 64;

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function locationId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function timezone(value: unknown): string | null {
  const zone = optionalText(value);
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch { return null; }
}

function parseLocation(value: unknown): WeatherLocation | null {
  const data = record(value);
  const name = optionalText(data?.name);
  const latitude = number(data?.latitude);
  const longitude = number(data?.longitude);
  if (!data || !locationId(data.id) || !name || latitude === null || Math.abs(latitude) > 90 || longitude === null || Math.abs(longitude) > 180) return null;
  const countryCode = optionalText(data.countryCode ?? data.country_code)?.toUpperCase();
  return {
    provider: 'open-meteo', id: data.id, name, latitude, longitude,
    region: optionalText(data.region ?? data.admin1), country: optionalText(data.country),
    countryCode: countryCode && /^[A-Z]{2}$/.test(countryCode) ? countryCode : null, timezone: timezone(data.timezone),
  };
}

function cityFromProvider(value: unknown) {
  const data = record(value);
  return typeof data?.feature_code === 'string' && data.feature_code.startsWith('PPL') ? parseLocation(data) : null;
}

function readForecast(data: Record<string, unknown>): WeatherStats {
  const current = record(data.current);
  const observedAt = new Date((number(current?.time) ?? NaN) * 1_000);
  const temperature = number(current?.temperature_2m);
  const weatherCode = number(current?.weather_code);
  if (!current || temperature === null || weatherCode === null || !Number.isFinite(observedAt.getTime())) {
    throw new BadGatewayException('Open-Meteo did not return a complete weather reading.');
  }
  return {
    temperature, weatherCode, observedAt: observedAt.toISOString(), feelsLike: number(current.apparent_temperature),
    humidity: number(current.relative_humidity_2m), uvIndex: number(current.uv_index), windSpeed: number(current.wind_speed_10m),
  };
}

function searchRateLimit() {
  return new HttpException('City search is temporarily rate-limited. Try again shortly.', HttpStatus.TOO_MANY_REQUESTS);
}

function retryAt(response: Response) {
  const header = response.headers.get('retry-after');
  if (!header) return Date.now() + retryMs;
  const until = /^\d+$/.test(header) ? Date.now() + Number(header) * 1_000 : Date.parse(header);
  return Number.isFinite(until) && until > Date.now() ? until : Date.now() + retryMs;
}

type ForecastCache = {
  key: string;
  weather?: WeatherStats;
  freshUntil: number;
  nextAttemptAt: number;
  pending?: Promise<void>;
};

@Injectable()
export class WeatherService {
  private readonly searches = new Map<string, { expiresAt: number; cities: WeatherLocation[] }>();
  private readonly pendingSearches = new Map<string, Promise<WeatherLocation[]>>();
  private geocodingPausedUntil = 0;
  private forecastPausedUntil = 0;
  private forecast?: ForecastCache;

  constructor(private readonly prisma: PrismaService) {}

  async getLocation(): Promise<WeatherLocation | null> {
    const saved = await this.prisma.configuration.findUnique({ where: { id: locationKey }, select: { value: true } });
    if (!saved) return null;
    try { return parseLocation(JSON.parse(saved.value)); } catch { return null; }
  }

  async search(input: unknown): Promise<WeatherLocation[]> {
    if (typeof input !== 'string' || input.length > 100) throw new BadRequestException('Enter a city name of up to 100 characters.');
    const query = input.trim().replace(/\s+/g, ' ').normalize('NFC');
    if (query.length < 3) return [];
    const key = query.toLocaleLowerCase('en');
    const cached = this.searches.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.cities;
    if (cached) this.searches.delete(key);
    const pending = this.pendingSearches.get(key);
    if (pending) return pending;
    const request = this.searchProvider(query).then(cities => {
      if (this.searches.size >= maxSearchEntries) this.searches.delete(this.searches.keys().next().value!);
      this.searches.set(key, { expiresAt: Date.now() + searchTtlMs, cities });
      return cities;
    }).finally(() => this.pendingSearches.delete(key));
    this.pendingSearches.set(key, request);
    return request;
  }

  private async searchProvider(query: string) {
    const data = await this.geocode('/v1/search', { name: query, count: '20', language: 'en' });
    const byId = new Map<number, WeatherLocation>();
    for (const item of Array.isArray(data.results) ? data.results : []) {
      const city = cityFromProvider(item);
      if (city && !byId.has(city.id)) byId.set(city.id, city);
      if (byId.size === 10) break;
    }
    return Array.from(byId.values());
  }

  async saveLocation(id: unknown): Promise<WeatherLocation> {
    if (!locationId(id)) throw new BadRequestException('Choose a city from the search results.');
    const city = cityFromProvider(await this.geocode('/v1/get', { id: String(id), language: 'en' }));
    if (!city || city.id !== id) throw new BadRequestException('This city could not be verified. Search and choose it again.');
    const value = JSON.stringify(city);
    await this.prisma.configuration.upsert({ where: { id: locationKey }, create: { id: locationKey, name: locationKey, value }, update: { value } });
    return city;
  }

  async getWeather(): Promise<DashboardWeather> {
    const location = await this.getLocation();
    if (!location) return { status: 'unconfigured' };
    const key = `${location.id}:${location.latitude}:${location.longitude}:${location.timezone}`;
    if (this.forecast?.key !== key) this.forecast = { key, freshUntil: 0, nextAttemptAt: 0 };
    const cache = this.forecast;
    const now = Date.now();
    if (!cache.pending && now >= cache.nextAttemptAt && now >= this.forecastPausedUntil) {
      cache.pending = this.loadForecast(location).then(weather => {
        cache.weather = weather;
        cache.freshUntil = Date.now() + forecastTtlMs;
        cache.nextAttemptAt = cache.freshUntil;
      }).catch(error => {
        logServerError('WeatherService.getWeather', error, { provider: 'Open-Meteo', stage: 'refresh forecast' });
        cache.nextAttemptAt = Date.now() + retryMs;
      }).finally(() => { cache.pending = undefined; });
    }
    await cache.pending;
    if (!cache.weather) return { status: 'unavailable', location };
    return { status: Date.now() < cache.freshUntil ? 'current' : 'stale', location, weather: cache.weather };
  }

  private async geocode(path: '/v1/search' | '/v1/get', params: Record<string, string>) {
    if (Date.now() < this.geocodingPausedUntil) throw searchRateLimit();
    const url = new URL(path, geocodingHost);
    url.search = new URLSearchParams(params).toString();
    const response = await this.request(url);
    if (response.status === 429) {
      this.geocodingPausedUntil = retryAt(response);
      throw searchRateLimit();
    }
    if (path === '/v1/get' && [400, 404].includes(response.status)) throw new BadRequestException('Choose a valid city from the search results.');
    return this.readJson(response);
  }

  private async loadForecast(location: WeatherLocation) {
    const url = new URL(forecastUrl);
    url.search = new URLSearchParams({
      latitude: String(location.latitude), longitude: String(location.longitude), timezone: location.timezone ?? 'auto', timeformat: 'unixtime',
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,uv_index,wind_speed_10m,weather_code', wind_speed_unit: 'kmh',
    }).toString();
    const response = await this.request(url);
    if (response.status === 429) this.forecastPausedUntil = retryAt(response);
    return readForecast(await this.readJson(response));
  }

  private async request(url: URL) {
    try { return await fetch(url, { signal: AbortSignal.timeout(4_000), redirect: 'error' }); } catch (error) {
      throw new BadGatewayException('CloudGate could not connect to Open-Meteo. Try again shortly.', { cause: error });
    }
  }

  private async readJson(response: Response) {
    if (response.ok) {
      const data = record(await response.json().catch(error => {
        logServerError('WeatherService.readJson', error, { provider: 'Open-Meteo', stage: 'decode response' });
        return null;
      }));
      if (data && data.error !== true) return data;
    }
    throw new BadGatewayException('Open-Meteo is temporarily unavailable. Try again shortly.', {
      cause: new Error(`Open-Meteo returned HTTP ${response.status} or an invalid result.`),
    });
  }
}
